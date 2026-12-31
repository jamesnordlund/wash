import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { quote, type Review } from "../review.js";
import { executable, handover } from "./interactive.js";
import { reviewTerminal } from "./review.js";

type Fields = Record<string, unknown>;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const tools = [
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "dynamicToolCall",
  "collabAgentToolCall",
  "imageGeneration",
];
const say = (text: string) => process.stderr.write("Wash: " + text + "\n");

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unexpected Codex response");
}

function fields(value: unknown): Fields {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}

function excerpt(item: Fields, part: "start" | "end" | "stopped" = "start"): string {
  let text = item.text;
  if (item.type === "userMessage") {
    check(Array.isArray(item.content));
    text = item.content
      .map(fields)
      .map((part) => {
        if (part.type !== "text") return "[attachment]";
        check(typeof part.text === "string");
        return part.text;
      })
      .join(" ");
  }
  check(typeof text === "string" && (part === "stopped" || text.trim()));
  const chars = Array.from(text);
  if (chars.length <= 160) return quote(text);
  return part === "end"
    ? "…" + quote(chars.slice(-160).join(""))
    : quote(chars.slice(0, 160).join("")) + "…";
}

function omission(turn: Fields): string {
  if (!Array.isArray(turn.items)) return "unsupported turn";
  if (!turn.items.length) return turn.status + " turn (no items)";
  try {
    const first = fields(turn.items[0]);
    if (first.type === "userMessage") return "user " + excerpt(first, "stopped");
    if (typeof first.type === "string") return "item " + quote(first.type);
  } catch {
    // The first omitted item may itself be unsupported.
  }
  return "unsupported item";
}

function cutsFor(turns: Fields[]): Review["cuts"] {
  const ids = new Set<string>();
  for (const { id, status } of turns) {
    check(typeof id === "string" && id && !ids.has(id));
    ids.add(id);
    check(status === "completed" || status === "interrupted" || status === "failed");
  }
  const cuts: Review["cuts"][number][] = [];
  for (const [i, turn] of turns.entries()) {
    try {
      check(turn.itemsView === "full" && Array.isArray(turn.items));
      const items = turn.items.map(fields);
      for (const item of items) {
        check(typeof item.id === "string" && item.id);
        check(typeof item.type === "string");
        if (tools.includes(item.type)) {
          check(
            item.status === "completed" ||
              item.status === "failed" ||
              (item.status === "declined" &&
                (item.type === "commandExecution" || item.type === "fileChange")) ||
              (item.status === "interrupted" && item.type === "collabAgentToolCall"),
          );
        } else {
          check(
            [
              "userMessage",
              "agentMessage",
              "plan",
              "reasoning",
              "hookPrompt",
              "functionCallOutput",
              "subAgentActivity",
              "webSearch",
              "imageView",
              "sleep",
              "enteredReviewMode",
              "exitedReviewMode",
              "contextCompaction",
            ].includes(item.type),
          );
          check(item.status === undefined);
        }
      }
      if (turn.status !== "completed") continue;
      check(!turn.error);
      if (items.length === 1 && items[0]?.type === "contextCompaction") continue;
      const user = items.filter((item) => item.type === "userMessage").at(-1);
      const answer = items.filter((item) => item.type === "agentMessage").at(-1);
      check(
        user &&
          answer &&
          answer.phase !== "commentary" &&
          items.indexOf(user) < items.indexOf(answer),
      );
      const next = turns[i + 1];
      cuts.push({
        id: turn.id as string,
        retained: "user " + excerpt(user) + "; assistant " + excerpt(answer, "end"),
        omitted: next ? omission(next) : null,
      });
    } catch {
      // A later cut would retain an unsupported or incomplete turn.
      break;
    }
  }
  return cuts;
}

// One private process, one outstanding client request. Keep checking frames
// after ending stdin: a conflicting notification can arrive during shutdown.
function appServer(
  cli: string,
  dir: string,
  signal: AbortSignal,
  notify: (method: string, params: Fields) => void,
) {
  const child = spawn(cli, ["app-server"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const failed = new AbortController();
  const stopped = AbortSignal.any([signal, failed.signal]);
  const stop = () => failed.abort();
  let draining = false;
  const premature = () => {
    if (!draining) stop();
  };
  const closed = new Promise<void>((resolve) =>
    child.once("close", (code, reason) => {
      if (!draining || code !== 0 || reason) stop();
      resolve();
    }),
  );
  child.once("error", stop).once("exit", premature);
  child.stdin.on("error", stop);
  lines.on("error", stop).once("close", premature);
  let id = 0;
  let pending: { resolve: (value: Fields) => void; reject: () => void } | undefined;
  stopped.addEventListener("abort", () => pending?.reject(), { once: true });
  function send(data: Fields) {
    stopped.throwIfAborted();
    child.stdin.write(JSON.stringify(data) + "\n");
  }
  lines.on("line", (line) => {
    try {
      const frame = fields(JSON.parse(line));
      if (frame.method !== undefined) {
        check(typeof frame.method === "string" && !("result" in frame || "error" in frame));
        if (frame.id === undefined) notify(frame.method, fields(frame.params ?? {}));
        else {
          check(typeof frame.id === "string" || typeof frame.id === "number");
          const error = { code: -32601, message: "Unsupported by Wash" };
          if (child.stdin.writable)
            child.stdin.write(JSON.stringify({ id: frame.id, error }) + "\n");
          stop();
        }
      } else {
        check(pending && frame.id === id && frame.error === undefined);
        pending.resolve(fields(frame.result));
        pending = undefined;
      }
    } catch {
      stop();
    }
  });
  return {
    stopped,
    send,
    call(method: string, params: Fields) {
      return new Promise<Fields>((resolve, reject) => {
        pending = { resolve, reject };
        send({ id: ++id, method, params });
      });
    },
    async close() {
      draining = true;
      child.stdin.end();
      const timer = setTimeout(() => {
        stop();
        child.kill("SIGKILL");
        child.stdout.destroy();
      }, 1500);
      await closed;
      clearTimeout(timer);
      return !failed.signal.aborted;
    },
  };
}

async function history(server: ReturnType<typeof appServer>, threadId: string, dir: string) {
  const { thread } = await server.call("thread/read", { threadId });
  const source = fields(thread);
  check(
    source.id === threadId &&
      source.cwd === dir &&
      source.ephemeral === false &&
      process.cwd() === dir,
  );
  const status = fields(source.status).type;
  check(status === "idle" || status === "notLoaded");
  const turns: Fields[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await server.call("thread/turns/list", {
      threadId,
      cursor,
      sortDirection: "asc",
      itemsView: "full",
    });
    check(Array.isArray(page.data));
    turns.push(...page.data.map(fields));
    if (page.nextCursor === null) break;
    check(typeof page.nextCursor === "string" && page.nextCursor && !cursors.has(page.nextCursor));
    cursor = page.nextCursor;
    cursors.add(cursor);
  }
  const cuts = cutsFor(turns);
  check(cuts.length);
  return { source, turns, cuts };
}

export async function washCodex(threadId: string, dir: string, signal: AbortSignal): Promise<void> {
  let phase = "Codex App Server unavailable";
  let creating = false;
  let reported: string | undefined;
  let fork: string | undefined;
  let conflict = false;
  let checkingGoal = false;
  let ready = false;

  function checkId(id: unknown) {
    const valid =
      typeof id === "string" && uuid.test(id) && id !== threadId && (!reported || id === reported);
    if (!valid) conflict = true;
    check(valid && !conflict);
    if (!reported) {
      reported = id;
      say("Provisional Codex fork ID: " + id);
    }
    return id;
  }

  function identify(result: Fields, reply: boolean) {
    const thread = fields(result.thread);
    const id = checkId(thread.id);
    if (result.threadId !== undefined) checkId(result.threadId);
    check(thread.cwd === dir && thread.ephemeral === false);
    if (reply || result.cwd !== undefined) check(result.cwd === dir);
    if (reply || thread.forkedFromId !== undefined) check(thread.forkedFromId === threadId);
    if (reply || thread.status !== undefined) check(fields(thread.status).type === "idle");
    return id;
  }

  function checkGoalOwner(goal: unknown) {
    const owner = fields(goal).threadId;
    if (owner !== undefined) checkId(owner);
  }

  function notify(method: string, params: Fields) {
    if (creating && params.threadId !== undefined) checkId(params.threadId);
    if (method === "thread/started") {
      try {
        check(creating);
        identify(params, false);
      } catch (error) {
        conflict = true;
        throw error;
      }
    }
    check(!method.startsWith("turn/") && !method.startsWith("item/") && method !== "error");
    if (method === "thread/status/changed") {
      const status = fields(params.status).type;
      check(status === "idle" || status === "notLoaded");
    }
    check(method !== "thread/reverted" && method !== "thread/deleted");
    if (creating && method === "thread/goal/updated") {
      checkGoalOwner(params.goal);
      check(!checkingGoal);
    }
  }

  if (signal.aborted) {
    say("Cancelled. No fork; correction unsent.");
    return;
  }
  try {
    const cli = executable("codex");
    const server = appServer(cli, dir, signal, notify);
    let correction: string;
    let clean: boolean;
    try {
      phase = "Wash requires Codex >=0.179.0 <0.180.0 for experimental goal deferral";
      const { userAgent } = await server.call("initialize", {
        clientInfo: { name: "wash", version: "0.3.1" },
        capabilities: { experimentalApi: true },
      });
      check(
        typeof userAgent === "string" &&
          /^wash\/0\.179\.(?:0|[1-9]\d*)(?:\s|$)/u.test(userAgent) &&
          !/\swash\/\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?(?:\s|$)/u.test(userAgent),
      );
      server.send({ method: "initialized" });
      phase = "Codex history unavailable, ambiguous, incomplete or in another workspace";
      const snapshot = await history(server, threadId, dir);
      phase = "Cannot safely review this thread; use a private terminal at least 64 × 14";
      const choice = await reviewTerminal(
        "codex",
        { source: threadId, workspace: dir, cuts: snapshot.cuts },
        server.stopped,
      );
      if (!choice) {
        say("Review cancelled. No fork; correction unsent.");
        return;
      }
      correction = choice.correction;
      phase = "Codex treats an initial ! as a shell escape";
      check(!correction.startsWith("!"));
      phase = "Codex source, executable or selected cut changed";
      const fresh = await history(server, threadId, dir);
      check(
        isDeepStrictEqual(snapshot, fresh) && fresh.cuts.some((cut) => cut.id === choice.cutId),
      );
      check(executable("codex") === cli);
      server.stopped.throwIfAborted();
      creating = true;
      const result = await server.call("thread/fork", {
        threadId,
        lastTurnId: choice.cutId,
        ephemeral: false,
        excludeTurns: true,
        deferGoalContinuation: true,
      });
      fork = identify(result, true);
      const cleared = await server.call("thread/goal/clear", {
        threadId: fork,
        origin: "automatic",
      });
      if (cleared.threadId !== undefined) checkId(cleared.threadId);
      check(typeof cleared.cleared === "boolean");
      checkingGoal = true;
      const readback = await server.call("thread/goal/get", { threadId: fork });
      if (readback.threadId !== undefined) checkId(readback.threadId);
      if (readback.goal !== null) checkGoalOwner(readback.goal);
      check(readback.goal === null);
    } finally {
      clean = await server.close();
    }
    check(clean && !conflict);
    ready = true;
    check(executable("codex") === cli);
    const delivery = await handover(
      cli,
      ["--no-daemon", "resume", fork, "--", correction],
      dir,
      signal,
    );
    if (delivery === "uncertain") {
      say(
        "Interactive Codex handover: delivery and persistence uncertain. Inspect native history first; do not resend.",
      );
      return;
    }
  } catch {
    process.exitCode = 1;
    if (!creating) {
      say((signal.aborted ? "Cancelled" : phase) + ". No fork; correction unsent.");
      return;
    }
    if (!ready) {
      const child = fork && !conflict ? "child " + fork : "child unknown";
      say(`Codex fork unverified: ${child}. Correction unsent. Inspect native history first.`);
      say(
        "A copied goal may persist and redirect work. Before resuming, safely identify the child, clear its goal if needed and verify absence with native controls.",
      );
      return;
    }
  }
  process.exitCode = 1;
  say("Correction unsent. Recover in the same workspace/profile: codex --no-daemon resume " + fork);
}
