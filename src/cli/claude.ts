import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { quote, type Review } from "../review.js";
import { reviewTerminal } from "./review.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function executable(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, process.platform === "win32" ? "claude.exe" : "claude");
    try {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not an executable on this PATH entry.
    }
  }
  throw new Error("Claude CLI unavailable");
}

function check(value: unknown): asserts value {
  if (!value) throw new Error("Unsupported Claude history");
}

function message(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function excerpt(text: string, end = false): string {
  const chars = Array.from(text);
  if (chars.length <= 160) return quote(text);
  return end ? "…" + quote(chars.slice(-160).join("")) : quote(chars.slice(0, 160).join("")) + "…";
}

function cutsFor(rows: SessionMessage[], sessionId: string): Review["cuts"] {
  const rowIds = new Set<string>();
  const responses = new Set<string>();
  const calls = new Set<string>();
  const pending = new Set<string>();
  const cuts: Review["cuts"][number][] = [];
  let blocked = false;
  let prompt: string | undefined;
  let response: string | undefined;
  let answer = "";
  let reason: unknown;
  for (const [i, row] of rows.entries()) {
    check(
      row.session_id === sessionId &&
        row.parent_agent_id === null &&
        row.parent_tool_use_id === null,
    );
    check(uuid.test(row.uuid) && !rowIds.has(row.uuid));
    rowIds.add(row.uuid);
    const previous = cuts.at(-1);
    if (row.type === "system") {
      // Historical notices and compaction can be indistinguishable. Validate
      // the remaining rows, but never offer a prefix containing this one.
      check(previous && !pending.size);
      if (previous.omitted === null) previous.omitted = "system message";
      blocked = true;
      continue;
    }
    check(row.type === "user" || row.type === "assistant");
    const msg = message(row.message);
    check(msg.role === row.type);
    const content =
      typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : msg.content;
    const stopped =
      row.type === "assistant" &&
      (msg.stop_reason === "stop_sequence" || msg.stop_reason === "refusal");
    check(Array.isArray(content) && (content.length || stopped));
    const results = row.type === "user" && pending.size > 0;
    if (row.type === "assistant" && !response) {
      check(
        prompt && !pending.size && typeof msg.id === "string" && msg.id && !responses.has(msg.id),
      );
      responses.add(msg.id);
      response = msg.id;
      answer = "";
      reason = undefined;
    }
    let text = "";
    let nonText = false;
    for (const raw of content) {
      const block = message(raw);
      if (results) {
        check(
          block.type === "tool_result" &&
            typeof block.tool_use_id === "string" &&
            pending.delete(block.tool_use_id),
        );
      } else if (block.type === "text") {
        check(typeof block.text === "string");
        text += block.text;
      } else if (block.type === "image" || block.type === "document") {
        nonText = true;
        blocked = true;
      } else if (row.type === "assistant" && block.type === "tool_use") {
        check(typeof block.id === "string" && block.id && !calls.has(block.id));
        calls.add(block.id);
        pending.add(block.id);
      } else {
        check(
          row.type === "assistant" &&
            (block.type === "thinking" || block.type === "redacted_thinking"),
        );
      }
    }
    if (row.type === "user") {
      if (results) continue;
      if (prompt && content.length === 1 && text === "[Request interrupted by user]") {
        blocked = true;
        prompt = undefined;
        continue;
      }
      check(prompt === undefined && (text.trim() || nonText));
      prompt = text.trim() ? "user " + excerpt(text) : "user (non-text content)";
      if (previous?.omitted === null) previous.omitted = prompt;
      continue;
    }
    check(prompt && response === msg.id);
    answer += text;
    if (msg.stop_reason != null) {
      check(!reason || reason === msg.stop_reason);
      reason = msg.stop_reason;
    }
    const next = rows[i + 1];
    if (next?.type === "assistant" && message(next.message).id === response) continue;
    response = undefined;
    check(msg.stop_reason === reason);
    if (pending.size) {
      check(reason === "tool_use");
      continue;
    }
    check(reason === "end_turn" || stopped);
    if (stopped || !answer.trim()) blocked = true;
    // A failed fallback can end the refused turn without a second user row.
    // Keep its prompt for validation, not for selection.
    const fallback = rows[i + 2];
    if (
      reason === "refusal" &&
      next?.type === "system" &&
      next.message === undefined &&
      i + 3 === rows.length &&
      fallback?.type === "assistant" &&
      message(fallback.message).stop_reason === "stop_sequence"
    ) {
      continue;
    }
    if (!blocked) {
      cuts.push({
        id: row.uuid,
        retained: prompt + "; assistant " + excerpt(answer, true),
        omitted: null,
      });
    }
    prompt = undefined;
  }
  check(cuts.length && !pending.size && !prompt);
  return cuts;
}

export async function washClaude(
  sessionId: string,
  dir: string,
  signal: AbortSignal,
): Promise<void> {
  const say = (text: string) => process.stderr.write("Wash: " + text + "\n");
  const read = async () => {
    signal.throwIfAborted();
    const info = await getSessionInfo(sessionId, { dir });
    check(info?.sessionId === sessionId && info.cwd === dir && process.cwd() === dir);
    const rows = await getSessionMessages(sessionId, { dir, includeSystemMessages: true });
    return { rows, cuts: cutsFor(rows, sessionId) };
  };
  let phase = "Claude executable unavailable on PATH";
  let creating = false;
  let fork: string | undefined;
  let started = false;
  try {
    const cli = executable();
    phase =
      "Claude source unavailable, ambiguous, compacted or incomplete; check the workspace and saved session";
    const snapshot = structuredClone(await read());
    phase = "Cannot safely review this session; use a private terminal at least 64 × 14";
    const choice = await reviewTerminal(
      "claude",
      { source: sessionId, workspace: dir, cuts: snapshot.cuts },
      signal,
    );
    if (!choice) {
      say("Review cancelled. No fork; correction unsent.");
      return;
    }
    phase = "Claude source, workspace, executable or selected cut changed";
    check(executable() === cli);
    const fresh = await read();
    check(isDeepStrictEqual(snapshot, fresh) && fresh.cuts.some((cut) => cut.id === choice.cutId));
    signal.throwIfAborted();
    creating = true;
    const { sessionId: id } = await forkSession(sessionId, { dir, upToMessageId: choice.cutId });
    check(typeof id === "string" && uuid.test(id) && id !== sessionId);
    fork = id;
    say("Claude fork: " + fork);
    signal.throwIfAborted();
    const child = spawn(cli, ["--resume", fork, "--", choice.correction], {
      cwd: dir,
      stdio: "inherit",
    });
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => {
          started = true;
          say("Interactive Claude handover started; delivery is not verified.");
        });
        child.once("error", reject);
        child.once("close", (code, reason) => {
          if (!started) return reject(new Error("Claude failed to start"));
          say(reason ? "Claude ended by signal " + reason : "Claude exited with code " + code);
          if (code === 0) resolve();
          else reject(new Error("Handover ended"));
        });
      });
    } finally {
      signal.removeEventListener("abort", stop);
    }
  } catch {
    process.exitCode = 1;
    if (!creating) say((signal.aborted ? "Cancelled" : phase) + ". No fork; correction unsent.");
    else if (!fork)
      say(
        "Fork creation uncertain. Correction unsent. Inspect native history in the session picker first; do not retry.",
      );
    else if (!started) say("No handover. Correction unsent.");
  } finally {
    if (fork) {
      if (started)
        say(
          "Correction delivery and persistence uncertain. Inspect native history first; do not resend.",
        );
      say("Recover on this fork in the same workspace/profile: claude --resume " + fork);
    }
  }
}
