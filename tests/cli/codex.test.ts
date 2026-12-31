import { EventEmitter } from "node:events";
import { delimiter, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { washCodex } from "../../src/cli/codex.js";
import { reviewTerminal } from "../../src/cli/review.js";

const { spawn, executable } = vi.hoisted(() => ({ spawn: vi.fn(), executable: vi.fn() }));
vi.mock("node:fs", () => ({
  statSync: executable,
  accessSync: vi.fn(),
  constants: { X_OK: 1 },
}));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../../src/cli/review.js", () => ({ reviewTerminal: vi.fn() }));
const source = "12345678-1234-4000-a000-123456789abc";
const fork = "12345678-1234-4000-a000-123456789def";
const dir = process.cwd();
const bin = resolve(dir, "..", "native tools");
const relative = [
  "",
  ".",
  "relative",
  ...(process.platform === "win32" ? ["\\local", "C:bin"] : []),
];
const cli = join(bin, process.platform === "win32" ? "codex.exe" : "codex");
const correction = "--literal '$(no)'\n\nλ! ";
const thread = { id: source, cwd: dir, ephemeral: false, status: { type: "notLoaded" } };
const target = { ...thread, id: fork, forkedFromId: source, status: { type: "idle" } };
const response = { thread: target, cwd: dir };
const user = (text: string) => ({
  type: "userMessage",
  id: "u" + text,
  content: [{ type: "text", text }],
});
const answer = (text: string) => ({ type: "agentMessage", id: "a" + text, text });
function turn(id: string) {
  return {
    id,
    status: "completed",
    itemsView: "full",
    items: [
      user("ask " + id),
      { type: "commandExecution", id: "c" + id, status: "completed" },
      answer("answer " + id),
    ],
  };
}
const compact = {
  ...turn("compact"),
  items: [{ type: "contextCompaction", id: "summary" }],
};
type Frame = {
  method?: string;
  id?: number;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
};
let frames: Frame[];
let output: string;
const calls = (method: string) => frames.filter((frame) => frame.method === method);
let stop: AbortController;
let child: ReturnType<typeof server>;
let page: (cursor: unknown) => unknown;
let replies: Record<string, (params: Frame["params"]) => unknown>;
let drain: () => void;
let closed: boolean;
const event = (method: string, params: object, id?: number) =>
  child.stdout.write(JSON.stringify({ method, params, id }) + "\n");

function close(code: number | null = 0, signal: string | null = null) {
  child.stdout.end();
  closed = true;
  child.emit("close", code, signal);
}

function server() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(() => close(null, "SIGKILL")),
  });
  proc.stdin.on("finish", () => drain());
  proc.stdin.on("data", (bytes) => {
    const frame: Frame = JSON.parse(String(bytes));
    frames.push(frame);
    const { id, method, params } = frame;
    if (!method || id === undefined) return;
    const result = replies[method]?.(params);
    if (result !== undefined) proc.stdout.write(JSON.stringify({ id, result }) + "\n");
  });
  return proc;
}

async function run() {
  await washCodex(source, dir, stop.signal);
  expect(child.stdin.writableEnded).toBe(true);
  expect(calls("thread/resume")).toHaveLength(0);
  expect(calls("turn/start")).toHaveLength(0);
  expect(calls("thread/fork").length).toBeLessThanOrEqual(1);
  for (const method of ["thread/goal/clear", "thread/goal/get"]) {
    expect(calls(method).length).toBeLessThanOrEqual(1);
    for (const { params } of calls(method)) expect(params?.threadId).toBe(fork);
  }
  expect(output).not.toContain(correction);
  expect(output).not.toContain("private");
}

beforeEach(() => {
  output = "";
  frames = [];
  stop = new AbortController();
  closed = false;
  drain = close;
  child = server();
  vi.stubEnv("PATH", [...relative, bin].join(delimiter));
  executable.mockReturnValue({ isFile: () => true });
  spawn.mockReturnValueOnce(child).mockImplementation(() => {
    const proc = new EventEmitter();
    queueMicrotask(() => {
      proc.emit("spawn");
      proc.emit("close", 0, null);
    });
    return proc;
  });
  page = (cursor) =>
    cursor
      ? { data: [turn("B"), turn("C")], nextCursor: null }
      : { data: [turn("A")], nextCursor: "more" };
  replies = {
    initialize: () => ({ userAgent: "wash/0.179.0 (synthetic)" }),
    "thread/read": () => ({ thread }),
    "thread/turns/list": (params) => page(params?.cursor),
    "thread/fork": () => response,
    "thread/goal/clear": () => ({ cleared: true }),
    "thread/goal/get": () => ({ goal: null }),
  };
  vi.mocked(reviewTerminal).mockResolvedValue({ cutId: "B", correction });
  vi.spyOn(process.stderr, "write").mockImplementation((data) => {
    output += data;
    return true;
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  process.exitCode = undefined;
});

it("refuses implicit or relative Codex lookup before launch", async () => {
  vi.stubEnv("PATH", relative.join(delimiter));
  await washCodex(source, dir, stop.signal);
  expect(spawn).not.toHaveBeenCalled();
  expect(output).toContain("Codex App Server unavailable");
});

it.each([
  "wash/0.179.0",
  "wash/0.179.1 (synthetic) tag=wash/0.180.0 wash/0.180.0/docs",
  "wash/0.179.10",
])("reviews with Codex user agent %j", async (userAgent) => {
  replies.initialize = () => ({ userAgent });
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  expect(spawn).toHaveBeenCalledTimes(2);
});

it.each([
  undefined,
  null,
  179,
  ["wash/0.179.0"],
  "",
  "codex/0.179.0",
  "wash/0.3.1",
  "wash/0.178.9",
  "wash/0.180.0",
  "wash/0.179.00",
  "wash/0.179.1-rc.1",
  "wash/0.179.1+build",
  " wash/0.179.0",
  "wash/0.179.0 wash/0.179.0",
  "wash/0.179.0 (synthetic)\twash/0.180.0 more",
  "wash/0.179.1 wash/0.179.1-rc.1",
])("refuses Codex user agent %j before browsing", async (userAgent) => {
  replies.initialize = () => ({ userAgent });
  await run();
  expect(frames.map((f) => f.method)).toEqual(["initialize"]);
  expect(reviewTerminal).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledOnce();
  expect(output).toContain("Codex >=0.179.0 <0.180.0 for experimental goal deferral");
  expect(output).not.toMatch(/child unknown|codex (?:--no-daemon )?resume/);
});

it.each([true, false])("defers and clears before launch (goal: %s)", async (active) => {
  const sourceGoal = active ? { objective: "private" } : null;
  let copiedGoal: unknown;
  let automaticWork = false;
  const launches: unknown[] = [];
  replies.initialize = () => ({ userAgent: "wash/0.179.0" });
  replies["thread/fork"] = (params) => {
    copiedGoal = sourceGoal;
    automaticWork = !!copiedGoal && !params?.deferGoalContinuation;
    event("thread/started", { thread: target });
    if (sourceGoal)
      event("thread/goal/updated", { threadId: fork, goal: { ...sourceGoal, threadId: fork } });
    return response;
  };
  drain = () => setImmediate(close);
  replies["thread/goal/clear"] = (params) => {
    if (params?.threadId === fork) copiedGoal = null;
    return { cleared: active };
  };
  replies["thread/goal/get"] = () => ({ goal: copiedGoal });
  spawn.mockImplementationOnce(() => {
    launches.push({ automaticWork, copiedGoal, closed });
    const proc = new EventEmitter();
    queueMicrotask(() => {
      proc.emit("spawn");
      proc.emit("close", 0);
    });
    return proc;
  });
  await run();
  expect(launches).toEqual([{ automaticWork: false, copiedGoal: null, closed: true }]);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenNthCalledWith(1, cli, ["app-server"], {
    cwd: dir,
    stdio: ["pipe", "pipe", "ignore"],
  });
  expect(calls("initialize")[0]?.params).toEqual({
    clientInfo: { name: "wash", version: "0.3.1" },
    capabilities: { experimentalApi: true },
  });
  expect(frames.map((f) => f.method)).toEqual([
    "initialize",
    "initialized",
    "thread/read",
    "thread/turns/list",
    "thread/turns/list",
    "thread/read",
    "thread/turns/list",
    "thread/turns/list",
    "thread/fork",
    "thread/goal/clear",
    "thread/goal/get",
  ]);
  expect(calls("thread/turns/list")[1]?.params).toEqual({
    threadId: source,
    cursor: "more",
    itemsView: "full",
    sortDirection: "asc",
  });
  expect(vi.mocked(reviewTerminal).mock.calls[0]![1].cuts[1]).toMatchObject({
    id: "B",
    retained: expect.stringMatching(/user.*ask B.*assistant.*answer B/),
    omitted: expect.stringContaining("ask C"),
  });
  expect(calls("thread/fork")[0]?.params).toEqual({
    threadId: source,
    lastTurnId: "B",
    ephemeral: false,
    excludeTurns: true,
    deferGoalContinuation: true,
  });
  expect(calls("thread/goal/clear")[0]?.params).toEqual({ threadId: fork, origin: "automatic" });
  expect(calls("thread/goal/get")[0]?.params).toEqual({ threadId: fork });
  expect(output).toContain(fork);
  expect(output).toContain("uncertain");
  expect(output).not.toMatch(/codex (?:--no-daemon )?resume/);
});

it.each([correction, "/compact", " !cmd", "\n!cmd", "hi!", "@x"])(
  "hands over %j literally once after clean shutdown",
  async (correction) => {
    vi.mocked(reviewTerminal).mockResolvedValue({ cutId: "B", correction });
    await run();
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenLastCalledWith(cli, ["--no-daemon", "resume", fork, "--", correction], {
      cwd: dir,
      stdio: "inherit",
    });
  },
);

const failed = { ...turn("C"), status: "failed", error: { message: "private" } };
it.each([
  ["interrupted", { ...turn("C"), status: "interrupted", items: [user("C")] }, 'user "C"'],
  ["failed", { ...failed, items: [user("C")] }, 'user "C"'],
  ["empty", { ...failed, items: [] }, "failed turn (no items)"],
  ["no input text", { ...failed, items: [{ ...user("C"), content: [] }] }, 'user ""'],
  ["answer before failure", failed, 'user "ask C"'],
] as const)("keeps A/B before %s C and names the first omission", async (_name, last, omitted) => {
  page = (cursor) =>
    cursor
      ? { data: [last], nextCursor: null }
      : { data: [turn("A"), turn("B")], nextCursor: "more" };
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  const { cuts } = vi.mocked(reviewTerminal).mock.calls[0]![1];
  expect(cuts.map(({ id }) => id)).toEqual(["A", "B"]);
  expect(cuts[1]?.omitted).toBe(omitted);
  expect(calls("thread/fork")[0]?.params?.lastTurnId).toBe("B");
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(output).not.toContain("private");
});

it("allows a completed turn after terminal stops and repeated item IDs across pages", async () => {
  const b = { ...turn("B"), items: turn("A").items };
  page = (cursor) =>
    cursor
      ? { data: [{ ...turn("I"), status: "interrupted" }, b], nextCursor: null }
      : { data: [turn("A"), failed], nextCursor: "more" };
  await run();
  const { cuts } = vi.mocked(reviewTerminal).mock.calls[0]![1];
  expect(cuts.map(({ id }) => id)).toEqual(["A", "B"]);
  expect(cuts[0]?.omitted).toBe('user "ask C"');
  expect(cuts[1]?.omitted).toBeNull();
  expect(calls("thread/fork")[0]?.params?.lastTurnId).toBe("B");
});

it("revalidates omitted errors without displaying them", async () => {
  let reads = 0;
  page = () => ({
    data: [turn("B"), { ...failed, error: { message: "private" + ++reads } }],
    nextCursor: null,
  });
  await run();
  expect(reads).toBe(2);
  expect(calls("thread/fork")).toHaveLength(0);
  expect(output).not.toContain("private");
});

it("offers cuts around standalone compaction with a precise omission", async () => {
  page = () => ({ data: [turn("A"), turn("B"), compact, turn("C")], nextCursor: null });
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  const { cuts } = vi.mocked(reviewTerminal).mock.calls[0]![1];
  expect(cuts.map(({ id }) => id)).toEqual(["A", "B", "C"]);
  expect(cuts[1]?.omitted).toBe('item "contextCompaction"');
  expect(calls("thread/fork")[0]?.params?.lastTurnId).toBe("B");
  expect(spawn).toHaveBeenCalledTimes(2);
});

it("revalidates standalone compaction even when the displayed cuts are unchanged", async () => {
  let reads = 0;
  page = () => ({
    data: [turn("B"), { ...compact, id: "compact" + ++reads }],
    nextCursor: null,
  });
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  expect(calls("thread/fork")).toHaveLength(0);
});

it.each([
  [{ itemsView: "summary" }, 'item "contextCompaction"'],
  [{ items: [...compact.items, user("unfinished")] }, 'item "contextCompaction"'],
  [{ items: [{ type: "fileChange", id: "open", status: "inProgress" }] }, 'item "fileChange"'],
  [{ items: [{ type: "unknown", id: "new" }] }, 'item "unknown"'],
] as const)("keeps only the safe prefix before %j", async (change, omitted) => {
  page = () => ({ data: [turn("A"), { ...compact, ...change }, turn("B")], nextCursor: null });
  await run();
  const { cuts } = vi.mocked(reviewTerminal).mock.calls[0]![1];
  expect(cuts.map(({ id }) => id)).toEqual(["A"]);
  expect(cuts[0]?.omitted).toBe(omitted);
  expect(calls("thread/fork")).toHaveLength(0);
});

it.each([
  "duplicate",
  "cursor",
  "tool",
  "partial",
  "busy",
  "active",
  "edit",
  "cancel",
  "changed",
  "!",
])("refuses %s before fork", async (action) => {
  let reads = 0;
  page = (cursor) => {
    const b = turn("B");
    if (action === "partial") b.itemsView = "summary";
    if (action === "busy") b.status = "inProgress";
    if (action === "tool") b.items[1] = { type: "fileChange", id: "item", status: "inProgress" };
    if (action === "edit" && reads++ > 0) b.items[2] = answer("changed");
    if (action === "duplicate") return { data: [b], nextCursor: cursor ? null : "more" };
    return {
      data: action === "busy" ? [turn("A"), b] : [b],
      nextCursor: action === "cursor" ? "again" : null,
    };
  };
  if (action === "active")
    replies["thread/read"] = () => ({ thread: { ...thread, status: { type: "active" } } });
  if (action === "cancel") vi.mocked(reviewTerminal).mockResolvedValue(undefined);
  if (action === "!") vi.mocked(reviewTerminal).mockResolvedValue({ cutId: "B", correction: "!x" });
  if (action === "changed")
    vi.mocked(reviewTerminal).mockImplementation(async () => {
      vi.stubEnv("PATH", resolve(dir, "..", "other"));
      return { cutId: "B", correction };
    });
  await run();
  expect(calls("thread/fork")).toHaveLength(0);
  if (action === "!") expect(output).toContain("shell escape");
  expect(spawn).toHaveBeenCalledOnce();
});

function stopped() {
  expect(spawn).toHaveBeenCalledOnce();
  expect(output).toMatch(/unsent/i);
  expect(output).toContain("Inspect native history");
  expect(output).not.toMatch(/codex (?:--no-daemon )?resume/);
  expect(process.exitCode).toBe(1);
}

function goalWarning(id = "child unknown") {
  stopped();
  expect(output).toContain(id);
  expect(output).toContain(
    "A copied goal may persist and redirect work. Before resuming, safely identify the child, clear its goal if needed and verify absence with native controls.",
  );
}

it.each([
  { cwd: "/other" },
  { threadId: source },
  { thread: { ...target, id: source } },
  { thread: { ...target, id: "--evil" } },
  { thread: { ...target, forkedFromId: undefined } },
  { thread: { ...target, forkedFromId: fork } },
  { thread: { ...target, cwd: "/other" } },
  { thread: { ...target, ephemeral: true } },
  { thread: { ...target, status: { type: "active" } } },
])("never clears an unverified reply child %j", async (change) => {
  replies["thread/fork"] = () => ({ ...response, ...change });
  await run();
  goalWarning();
  expect(calls("thread/goal/clear")).toHaveLength(0);
  expect(output).not.toContain("evil");
});

it.each(["abort", "notice alone", "conflict", "wrong reply", "request error", "loss"])(
  "reports a possible copied goal on %s during creation",
  async (action) => {
    replies["thread/fork"] = () => {
      if (action === "abort") stop.abort();
      if (action === "notice alone") {
        event("thread/started", { thread: target });
        child.stdout.end();
      }
      if (action === "conflict") {
        event("thread/started", { thread: { ...target, id: source } });
        return response;
      }
      if (action === "loss") child.stdout.write("private\n");
      if (action === "wrong reply" || action === "request error")
        child.stdout.write(
          JSON.stringify({
            id: action === "wrong reply" ? 999 : calls("thread/fork")[0]?.id,
            error: { message: "private" },
          }) + "\n",
        );
      return undefined;
    };
    await run();
    goalWarning();
    expect(calls("thread/goal/clear")).toHaveLength(0);
    if (action === "notice alone") expect(output).toContain(fork);
  },
);

it.each([
  ["clear", {}],
  ["clear", { cleared: "true" }],
  ["get", {}],
  ["get", { goal: { objective: "private" } }],
  ["get", { goal: { threadId: fork, objective: "private" } }],
  ["get", { goal: false }],
] as const)("requires affirmative protocol evidence at %s: %j", async (method, result) => {
  replies["thread/goal/" + method] = () => result;
  await run();
  goalWarning(fork);
  expect(output).not.toContain("child unknown");
  expect(calls("thread/goal/get")).toHaveLength(method === "clear" ? 0 : 1);
});

it.each(["clear", "get"])("rejects a conflicting thread ID on goal %s", async (method) => {
  replies["thread/goal/" + method] = () => ({ threadId: source, cleared: true, goal: null });
  await run();
  goalWarning();
  if (method === "clear") expect(calls("thread/goal/get")).toHaveLength(0);
});

it.each(["clear", "get"])("warns on cancellation during goal %s", async (method) => {
  replies["thread/goal/" + method] = () => stop.abort();
  await run();
  goalWarning(fork);
});

it.each(["turn/started", "item/started", "thread/status/changed"])(
  "stops unexpected work: %s",
  async (method) => {
    replies["thread/goal/clear"] = () => {
      event(method, { threadId: fork, status: { type: "active" } });
      return { cleared: true };
    };
    await run();
    expect(calls("thread/goal/get")).toHaveLength(0);
    goalWarning(fork);
  },
);

it("rejects unsolicited requests with protocol errors, never permissions", async () => {
  replies["thread/goal/get"] = () => {
    event("item/commandExecution/requestApproval", {}, 50);
    event("item/permissions/requestApproval", {}, 51);
    return { goal: null };
  };
  await run();
  expect(frames.filter((f) => !f.method)).toEqual(
    [50, 51].map((id) => ({ id, error: { code: -32601, message: expect.any(String) } })),
  );
  goalWarning(fork);
});

it.each(["before reply", "during drain"])("rejects conflicting ID %s", async (when) => {
  const other = "12345678-1234-4000-a000-123456789aaa";
  replies["thread/fork"] = () => {
    if (when === "before reply") event("thread/goal/updated", { threadId: other });
    return response;
  };
  drain = () => {
    if (when === "during drain")
      event("thread/status/changed", { threadId: other, status: { type: "idle" } });
    close();
  };
  await run();
  goalWarning();
  if (when === "before reply") expect(calls("thread/goal/clear")).toHaveLength(0);
});

it.each(["before reply", "on readback", "during drain"])(
  "rejects a conflicting goal owner %s",
  async (when) => {
    const goal = { threadId: source, objective: "private" };
    const update = () => event("thread/goal/updated", { threadId: fork, goal });
    replies["thread/fork"] = () => {
      if (when === "before reply") update();
      return response;
    };
    replies["thread/goal/get"] = () => ({ goal: when === "on readback" ? goal : null });
    drain = () => {
      if (when === "during drain") update();
      close();
    };
    await run();
    goalWarning();
    expect(calls("thread/goal/clear")).toHaveLength(when === "before reply" ? 0 : 1);
    expect(calls("thread/goal/get")).toHaveLength(when === "before reply" ? 0 : 1);
  },
);

it.each(["thread/reverted", "thread/deleted"])("rejects %s during drain", async (method) => {
  drain = () => {
    event(method, { threadId: fork });
    close();
  };
  await run();
  expect(calls("thread/goal/get")).toHaveLength(1);
  goalWarning("child " + fork);
});

it.each(["id", "parent", "cwd"])("invalidates a conflicting %s even on drain", async (field) => {
  drain = () => {
    const change = field === "parent" ? { forkedFromId: fork } : { [field]: source };
    event("thread/started", { thread: { ...target, ...change } });
    close();
  };
  await run();
  goalWarning();
});

it.each(["premature", "nonzero", "signal", "forced", "protocol", "work", "request", "goal"])(
  "requires a clean App Server close, not %s",
  async (action) => {
    replies["thread/goal/get"] = () => {
      if (action === "premature") child.emit("exit", 0);
      return { goal: null };
    };
    drain = () => {
      if (action === "forced") return;
      if (action === "protocol") child.stdout.write("private\n");
      if (action === "work") event("turn/started", { threadId: fork });
      if (action === "request") event("unsafe", {}, 100);
      if (action === "goal") event("thread/goal/updated", { threadId: fork, goal: {} });
      if (action === "signal") close(null, "SIGTERM");
      else close(action === "nonzero" ? 1 : 0);
    };
    await run();
    stopped();
    if (action === "goal") goalWarning(fork);
    if (action === "forced") expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  },
);

it.each(["missing", "changed", "abort", "spawn error", "exit", "signal"])(
  "distinguishes definite non-launch from uncertain delivery on %s after goal isolation",
  async (action) => {
    drain = () => {
      if (action === "missing") executable.mockReturnValue(undefined);
      if (action === "changed") vi.stubEnv("PATH", resolve(dir, "..", "other"));
      if (action === "abort") stop.abort();
      close();
    };
    spawn.mockImplementationOnce(() => {
      const proc = new EventEmitter();
      queueMicrotask(() => {
        if (action === "spawn error") proc.emit("error", new Error("private"));
        else {
          proc.emit("spawn");
          proc.emit("close", action === "exit" ? 1 : null, action === "exit" ? null : "SIGTERM");
        }
      });
      return proc;
    });
    await run();
    expect(output).toContain(fork);
    if (action === "exit" || action === "signal") {
      expect(output).toContain("uncertain");
      expect(output).not.toMatch(/codex (?:--no-daemon )?resume|unsent/);
      expect(output).toContain("Inspect native history");
    } else {
      expect(output).toMatch(/unsent/i);
      expect(output).toContain("codex --no-daemon resume " + fork + "\n");
    }
    expect(spawn).toHaveBeenCalledTimes(["missing", "changed", "abort"].includes(action) ? 1 : 2);
  },
);
