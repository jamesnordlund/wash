import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, parse } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { quote, type Review } from "../review.js";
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

function executable(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    // A Windows path rooted on the current drive still depends on the workspace.
    if (!isAbsolute(dir) || (process.platform === "win32" && parse(dir).root.length === 1))
      continue;
    const file = join(dir, process.platform === "win32" ? "codex.exe" : "codex");
    try {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not an executable on this PATH entry.
    }
  }
  throw new Error("Codex CLI unavailable");
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unexpected Codex response");
}

function fields(value: unknown): Fields {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}

function checkLimits(result: Fields) {
  check(result.approvalsReviewer === "user");
  const sandbox = fields(result.sandbox);
  check(sandbox.type === "readOnly" || sandbox.type === "workspaceWrite");
  for (const [name, value] of Object.entries(sandbox)) {
    if (name === "type") continue;
    if (name === "networkAccess") check(typeof value === "boolean");
    else {
      check(sandbox.type === "workspaceWrite");
      if (name === "writableRoots")
        check(
          Array.isArray(value) &&
            value.every((path) => typeof path === "string" && isAbsolute(path)),
        );
      else
        check(
          (name === "excludeTmpdirEnvVar" || name === "excludeSlashTmp") &&
            typeof value === "boolean",
        );
    }
  }
  const policy = result.approvalPolicy;
  if (policy === "untrusted" || policy === "on-request" || policy === "never") return;
  const limits = fields(policy);
  check(Object.keys(limits).length === 1);
  const granular = fields(limits.granular);
  const required = ["sandbox_approval", "rules", "mcp_elicitations"];
  const allowed = [...required, "request_permissions", "skill_approval"];
  check(required.every((key) => Object.hasOwn(granular, key)));
  check(
    Object.entries(granular).every(
      ([key, value]) => allowed.includes(key) && typeof value === "boolean",
    ),
  );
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

function cutsFor(turns: Fields[]): Review["cuts"] {
  const ids = new Set<string>();
  const itemIds = new Set<string>();
  const cuts: Review["cuts"][number][] = [];
  let blocked = false;
  for (const turn of turns) {
    check(typeof turn.id === "string" && turn.id && !ids.has(turn.id));
    ids.add(turn.id);
    const stopped = turn.status === "interrupted" || turn.status === "failed";
    check(stopped || (turn.status === "completed" && !turn.error));
    check(turn.itemsView === undefined || turn.itemsView === "full");
    check(Array.isArray(turn.items));
    const items = turn.items.map(fields);
    for (const item of items) {
      check(typeof item.id === "string" && item.id && !itemIds.has(item.id));
      itemIds.add(item.id);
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
    const previous = cuts.at(-1);
    if (previous?.omitted === null) {
      const first = items[0];
      if (!first) previous.omitted = turn.status + " turn (no items)";
      else if (first.type === "userMessage")
        previous.omitted = "user " + excerpt(first, stopped ? "stopped" : "start");
      else previous.omitted = "item " + quote(String(first.type));
    }
    if (stopped) {
      blocked = true;
      continue;
    }
    // Standalone compaction is part of the history, not an answer to cut at.
    if (items.length === 1 && items[0]?.type === "contextCompaction") continue;
    const user = items.filter((item) => item.type === "userMessage").at(-1);
    const answer = items.filter((item) => item.type === "agentMessage").at(-1);
    check(
      user &&
        answer &&
        answer.phase !== "commentary" &&
        items.indexOf(user) < items.indexOf(answer),
    );
    const retained = "user " + excerpt(user) + "; assistant " + excerpt(answer, "end");
    if (!blocked) cuts.push({ id: turn.id, retained, omitted: null });
  }
  return cuts;
}

function refuse(method: string) {
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval"
  ) {
    say(
      "Refused " +
        (method.includes("command") ? "command" : "file") +
        " approval; this may interrupt the reply.",
    );
    return { result: { decision: "cancel" } };
  }
  if (method === "item/permissions/requestApproval") {
    say("Refused additional permissions.");
    return { result: { permissions: {}, scope: "turn" } };
  }
  say("Refused unsupported Codex request: " + quote(method.slice(0, 80)));
  return { error: { code: -32601, message: "Unsupported by Wash" } };
}

// One private process, one outstanding client request. Server requests can
// arrive between any two frames, including before the turn/start response.
function appServer(
  dir: string,
  signal: AbortSignal,
  notify: (method: string, params: Fields) => void,
) {
  const child = spawn(executable(), ["app-server"], {
    cwd: dir,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const failed = new AbortController();
  const stopped = AbortSignal.any([signal, failed.signal]);
  const stop = () => failed.abort();
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => {
      stop();
      resolve();
    }),
  );
  child.once("error", stop);
  child.stdin.on("error", stop);
  lines.on("error", stop).once("close", stop);
  let id = 0;
  let pending: { method: string; resolve: (value: Fields) => void; reject: () => void } | undefined;
  stopped.addEventListener("abort", () => pending?.reject(), { once: true });
  function send(data: Fields) {
    stopped.throwIfAborted();
    child.stdin.write(JSON.stringify(data) + "\n");
  }
  lines.on("line", (line) => {
    if (stopped.aborted) return;
    try {
      const frame = fields(JSON.parse(line));
      if (typeof frame.method === "string") {
        if (frame.id !== undefined) {
          check(typeof frame.id === "string" || typeof frame.id === "number");
          send({ id: frame.id, ...refuse(frame.method) });
        } else notify(frame.method, fields(frame.params ?? {}));
      } else {
        check(pending && frame.id === id);
        if (frame.error !== undefined) {
          say("Codex returned an error for " + pending.method + ".");
          pending.reject();
        } else pending.resolve(fields(frame.result));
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
        pending = { method, resolve, reject };
        send({ id: ++id, method, params });
      });
    },
    async close() {
      lines.close();
      child.stdin.end();
      child.stdout.resume();
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        child.stdout.destroy();
      }, 1500);
      await closed;
      clearTimeout(timer);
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
  return { turns, cuts };
}

export async function washCodex(threadId: string, dir: string, signal: AbortSignal): Promise<void> {
  let phase = "Codex App Server unavailable";
  let creating = false;
  let fork: string | undefined;
  let conflict = false;
  let verifiedTarget = false;
  let sending = false;
  let correction: string;
  let turnId: string | undefined;
  let observed = false;
  let reply = "unknown";
  const early: [string, Fields][] = [];
  let complete: () => void;
  const finished = new Promise<void>((resolve) => {
    complete = resolve;
  });

  function identify(thread: Fields) {
    const id = thread.id;
    if (typeof id !== "string" || !uuid.test(id) || id === threadId) {
      conflict = true;
      return;
    }
    if ((fork && id !== fork) || (thread.forkedFromId != null && thread.forkedFromId !== threadId))
      conflict = true;
    if (fork !== id) {
      fork = id;
      say("Codex fork ID reported: " + id);
    }
  }

  function notify(method: string, params: Fields) {
    if (creating && !sending && method === "thread/started") {
      const thread = fields(params.thread);
      identify(thread);
      if (thread.cwd !== dir || thread.ephemeral !== false) conflict = true;
    }
    if (!sending || params.threadId !== fork || reply !== "unknown") return;
    if (method !== "turn/completed" && method !== "item/started" && method !== "item/completed")
      return;
    if (!turnId) {
      early.push([method, params]);
      return;
    }
    if (method === "turn/completed") {
      const turn = fields(params.turn);
      if (turn.id !== turnId) return;
      check(
        turn.status === "completed" || turn.status === "interrupted" || turn.status === "failed",
      );
      reply = turn.status;
      complete();
      return;
    }
    if (params.turnId !== turnId) return;
    const item = fields(params.item);
    if (item.type === "userMessage") {
      if (Array.isArray(item.content) && item.content.length === 1) {
        const part = fields(item.content[0]);
        if (part.type === "text" && part.text === correction) observed = true;
      }
    } else if (item.type === "agentMessage" && method === "item/completed") {
      if (typeof item.text !== "string" || !item.text.trim()) return;
      process.stderr.write("Agent: " + excerpt(item) + "\n");
    } else if (item.type === "webSearch" || item.type === "imageView") {
      const status = method === "item/started" ? "started" : "completed";
      process.stderr.write("Tool: " + item.type + " " + status + "\n");
    } else if (typeof item.type === "string" && tools.includes(item.type)) {
      const status =
        method === "item/started" ? "started" : quote(String(item.status).slice(0, 32));
      process.stderr.write("Tool: " + item.type + " " + status + "\n");
    }
  }

  if (signal.aborted) {
    say("Cancelled. No fork; correction unsent.");
    return;
  }
  let server: ReturnType<typeof appServer> | undefined;
  try {
    server = appServer(dir, signal, notify);
    await server.call("initialize", { clientInfo: { name: "wash", version: "0.3.0" } });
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
    phase = "Codex source or selected cut changed";
    const fresh = await history(server, threadId, dir);
    check(isDeepStrictEqual(snapshot, fresh) && fresh.cuts.some((cut) => cut.id === choice.cutId));
    server.stopped.throwIfAborted();
    creating = true;
    const result = await server.call("thread/fork", {
      threadId,
      lastTurnId: choice.cutId,
      ephemeral: false,
      excludeTurns: true,
      approvalsReviewer: "user",
    });
    const target = fields(result.thread);
    identify(target);
    if (result.threadId !== undefined && result.threadId !== fork) conflict = true;
    check(
      fork && !conflict && result.cwd === dir && target.cwd === dir && target.ephemeral === false,
    );
    verifiedTarget = true;
    check(fields(target.status).type === "idle");
    checkLimits(result);
    server.stopped.throwIfAborted();
    correction = choice.correction;
    sending = true;
    const start = await server.call("turn/start", {
      threadId: fork,
      input: [{ type: "text", text: correction }],
    });
    const turn = fields(start.turn);
    check(
      typeof turn.id === "string" &&
        turn.id &&
        (start.threadId === undefined || start.threadId === fork),
    );
    turnId = turn.id;
    for (const [method, params] of early) notify(method, params);
    server.stopped.throwIfAborted();
    server.stopped.addEventListener("abort", complete!, { once: true });
    await finished;
    if (!observed || reply !== "completed") process.exitCode = 1;
  } catch {
    process.exitCode = 1;
    if (!creating) say((signal.aborted ? "Cancelled" : phase) + ". No fork; correction unsent.");
  } finally {
    if (creating && (!verifiedTarget || conflict)) {
      say(
        "Fork creation or identity uncertain. Any reported ID is unverified. Correction unsent. Inspect native history first; do not resend.",
      );
    } else if (fork) {
      if (!sending)
        say(
          "Stopped before turn/start. Correction unsent. Inspect native history, workspace, routing and limits first.",
        );
      else {
        say(
          `Exact correction ${observed ? "observed" : "not observed"} in userMessage; reply: ${reply}.`,
        );
        say(
          "Delivery and persistence uncertain. Inspect native history first. Do not resend, even after reply failure.",
        );
      }
      say("Recover on this fork in the same workspace/profile: codex resume " + fork);
    }
    await server?.close();
  }
}
