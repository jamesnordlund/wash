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
const correction = " --literal\n\nlast ";
const thread = { id: source, cwd: dir, ephemeral: false, status: { type: "notLoaded" } };
const response = {
  thread: { ...thread, id: fork, forkedFromId: source, status: { type: "idle" } },
  cwd: dir,
  approvalsReviewer: "user",
  approvalPolicy: "on-request",
  sandbox: { type: "readOnly" },
};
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
const granular = { sandbox_approval: true, rules: false, mcp_elicitations: false };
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
let onStart: () => void;
let streamInput: boolean;
let onFork: () => unknown;
let page: (cursor: unknown) => unknown;
const event = (method: string, params: object, id?: number) =>
  child.stdout.write(
    JSON.stringify({ method, params: { threadId: fork, turnId: "D", ...params }, id }) + "\n",
  );
const finish = (status: string) => event("turn/completed", { turn: { id: "D", status } });
function server() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  proc.stdin.on("finish", () => {
    proc.stdout.end();
    proc.emit("close", 0);
  });
  proc.stdin.on("data", (bytes) => {
    const frame: Frame = JSON.parse(String(bytes));
    frames.push(frame);
    const { id, method, params } = frame;
    if (!method || id === undefined) return;
    const reply = (result: unknown) => proc.stdout.write(JSON.stringify({ id, result }) + "\n");
    if (method === "initialize") reply({});
    if (method === "thread/read") reply({ thread });
    if (method === "thread/turns/list") reply(page(params?.cursor));
    if (method === "thread/fork") reply(onFork());
    if (method === "turn/start") {
      if (streamInput) event("item/completed", { item: user(correction) });
      reply({ turn: { id: "D" } });
      onStart();
    }
  });
  return proc;
}
async function run() {
  await washCodex(source, dir, stop.signal);
  expect(child.stdin.writableEnded).toBe(true);
  expect(calls("thread/resume")).toHaveLength(0);
  expect(calls("turn/interrupt")).toHaveLength(0);
  expect(output).not.toContain(correction);
}

beforeEach(() => {
  output = "";
  frames = [];
  stop = new AbortController();
  child = server();
  vi.stubEnv("PATH", [...relative, bin].join(delimiter));
  executable.mockReturnValue({ isFile: () => true });
  spawn.mockReturnValue(child);
  page = (cursor) =>
    cursor
      ? { data: [turn("B"), turn("C")], nextCursor: null }
      : { data: [turn("A")], nextCursor: "more" };
  onFork = () => response;
  streamInput = true;
  onStart = () => finish("completed");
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

it("starts only the absolute Codex executable with literal app-server arguments", async () => {
  await run();
  expect(spawn).toHaveBeenCalledExactlyOnceWith(
    join(bin, process.platform === "win32" ? "codex.exe" : "codex"),
    ["app-server"],
    { cwd: dir, stdio: ["pipe", "pipe", "ignore"] },
  );
});

it("refuses implicit or relative Codex lookup before launch", async () => {
  vi.stubEnv("PATH", relative.join(delimiter));
  await washCodex(source, dir, stop.signal);
  expect(spawn).not.toHaveBeenCalled();
  expect(output).toContain("Codex App Server unavailable");
});

it.each([
  ["untrusted", { type: "readOnly", networkAccess: false }],
  ["never", { type: "workspaceWrite", writableRoots: [dir], excludeSlashTmp: true }],
  ["on-request", { type: "workspaceWrite", excludeTmpdirEnvVar: true }],
  [{ granular }, { type: "readOnly" }],
  [
    { granular: { ...granular, skill_approval: true, request_permissions: false } },
    { type: "readOnly" },
  ],
])("pages twice, forks persistently and preserves %j with %j", async (approvalPolicy, sandbox) => {
  onFork = () => ({ ...response, approvalPolicy, sandbox });
  await run();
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
    "turn/start",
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
    approvalsReviewer: "user",
  });
  expect(calls("turn/start")[0]?.params).toEqual({
    threadId: fork,
    input: [{ type: "text", text: correction }],
  });
  expect(output).toContain("codex resume " + fork);
  expect(output).toMatch(/Exact correction observed in userMessage.*reply: completed/s);
});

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
  expect(calls("turn/start")).toHaveLength(1);
  expect(output).not.toContain("private");
});

it("never selects a later answer across a failed turn", async () => {
  page = () => ({ data: [turn("B"), failed, turn("later")], nextCursor: null });
  vi.mocked(reviewTerminal).mockResolvedValue({ cutId: "later", correction });
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  expect(vi.mocked(reviewTerminal).mock.calls[0]![1].cuts.map(({ id }) => id)).toEqual(["B"]);
  expect(calls("thread/fork")).toHaveLength(0);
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

it.each([
  { id: "B" },
  { itemsView: "summary" },
  { items: [user("ask B")] },
  { items: [{ type: "fileChange", id: "open", status: "inProgress" }] },
  { status: "completed" },
  { status: "inProgress" },
])("still rejects unsafe omitted turns %j", async (change) => {
  page = () => ({ data: [turn("B"), { ...failed, ...change }], nextCursor: null });
  await run();
  expect(reviewTerminal).not.toHaveBeenCalled();
  expect(calls("thread/fork")).toHaveLength(0);
});

it("offers answers around standalone compaction and shows it as the first omitted item", async () => {
  page = () => ({ data: [turn("A"), turn("B"), compact, turn("C")], nextCursor: null });
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  const { cuts } = vi.mocked(reviewTerminal).mock.calls[0]![1];
  expect(cuts.map(({ id }) => id)).toEqual(["A", "B", "C"]);
  expect(cuts[1]?.omitted).toBe('item "contextCompaction"');
  expect(calls("thread/fork")[0]?.params?.lastTurnId).toBe("B");
  expect(calls("turn/start")).toHaveLength(1);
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
  { itemsView: "summary" },
  { status: "inProgress" },
  { id: "B" },
  { items: [{ type: "contextCompaction", id: "cB" }] },
  { items: [...compact.items, user("unfinished")] },
  { items: [...compact.items, { type: "fileChange", id: "open", status: "inProgress" }] },
])("rejects malformed or incomplete compaction history %j", async (change) => {
  page = () => ({ data: [turn("B"), { ...compact, ...change }], nextCursor: null });
  await run();
  expect(reviewTerminal).not.toHaveBeenCalled();
  expect(calls("thread/fork")).toHaveLength(0);
});

it.each([
  { sandbox: undefined },
  { sandbox: { type: "dangerFullAccess" } },
  { sandbox: { type: "externalSandbox" } },
  { sandbox: { type: "ReadOnly" } },
  { sandbox: { type: "readOnly", networkAccess: "yes" } },
  { sandbox: { type: "readOnly", writableRoots: [dir] } },
  { sandbox: { type: "workspaceWrite", writableRoots: ["relative"] } },
  { approvalPolicy: "on-failure" },
  { approvalPolicy: undefined },
  { approvalPolicy: { granular: { rules: true } } },
  { approvalPolicy: { granular: { ...granular, skill_approval: "yes" } } },
  { approvalPolicy: { granular, extra: true } },
  { approvalsReviewer: "auto_review" },
  { approvalsReviewer: undefined },
])("reports the fork but never starts under unexpected limits %j", async (change) => {
  onFork = () => ({ ...response, ...change });
  await run();
  expect(calls("turn/start")).toHaveLength(0);
  expect(output).toContain("codex resume " + fork);
  expect(output).toContain("unsent");
});

it.each([
  { cwd: "/other" },
  { thread: { ...response.thread, cwd: "/other" } },
  { thread: { ...response.thread, ephemeral: true } },
])("withholds resume for an unverified workspace or persistence %j", async (change) => {
  onFork = () => ({ ...response, ...change });
  await run();
  expect(calls("turn/start")).toHaveLength(0);
  expect(output).toContain(fork);
  expect(output).toContain("unsent");
  expect(output).toContain("unverified");
  expect(output).toContain("Inspect native history");
  expect(output).not.toContain("codex resume ");
});

it.each(["identity", "conflict", "lost"])(
  "does not rely on %s as a validated fork",
  async (action) => {
    onFork = () => {
      if (action === "lost") {
        event("thread/started", { thread: response.thread });
        child.stdout.end();
        return;
      }
      if (action === "conflict")
        event("thread/started", { thread: { ...response.thread, id: source } });
      return action === "identity" ? { ...response, thread } : response;
    };
    await run();
    expect(calls("turn/start")).toHaveLength(0);
    expect(output).not.toContain("codex resume ");
    if (action === "lost") expect(output).toContain(fork);
    expect(output).toContain("history");
  },
);

it.each(["duplicate", "cursor", "tool", "partial", "busy", "edit", "cancel"])(
  "refuses %s before fork",
  async (action) => {
    let reads = 0;
    page = () => {
      const b = turn("B");
      if (action === "partial") b.itemsView = "summary";
      if (action === "busy") b.status = "inProgress";
      if (action === "tool") b.items[1] = { type: "fileChange", id: "item", status: "inProgress" };
      if (action === "edit" && reads++ > 0) b.items[2] = answer("changed");
      return {
        data: action === "duplicate" ? [b, b] : [b],
        nextCursor: action === "cursor" ? "again" : null,
      };
    };
    if (action === "cancel") vi.mocked(reviewTerminal).mockResolvedValue(undefined);
    await run();
    expect(calls("thread/fork")).toHaveLength(0);
  },
);

it("shows escaped progress, refuses requests immediately, and waits for the matching completion", async () => {
  onStart = () => {
    event("turn/completed", { threadId: source, turn: { id: "D", status: "completed" } });
    event("turn/completed", { turn: { id: "X", status: "completed" } });
    event("item/completed", { item: answer("message\n\x1b[2J") });
    event("item/started", { item: { type: "commandExecution" } });
    event("item/commandExecution/requestApproval", {}, 11);
    event("item/fileChange/requestApproval", {}, 12);
    event("item/permissions/requestApproval", {}, 13);
    event("item/tool/requestUserInput", {}, 14);
    finish("interrupted");
  };
  await run();
  const replies = frames.filter((frame) => !frame.method);
  expect(replies.map(({ id, result }) => [id, result])).toEqual([
    [11, { decision: "cancel" }],
    [12, { decision: "cancel" }],
    [13, { permissions: {}, scope: "turn" }],
    [14, undefined],
  ]);
  expect(replies[3]?.error).toBeDefined();
  expect(output).not.toContain("\x1b");
  expect(output).toContain("Agent:");
  expect(output).toContain("commandExecution");
  expect(output.match(/refused/gi)).toHaveLength(4);
  expect(output).toContain("reply: interrupted");
});

it("skips blank live agent text and still refuses approval and reports completion", async () => {
  onStart = () =>
    setImmediate(() => {
      event("item/completed", { item: answer(" \t\n ") });
      event("item/commandExecution/requestApproval", {}, 11);
      finish("completed");
    });
  await run();
  expect(output).not.toContain("Agent:");
  expect(frames).toContainEqual({ id: 11, result: { decision: "cancel" } });
  expect(output).toContain("Refused command approval");
  expect(output).toContain("reply: completed");
});

it.each([
  { type: "webSearch", query: "private query" },
  { type: "imageView", path: "/private/image" },
])("shows only the lifecycle of $type without a status", async (item) => {
  onStart = () => {
    event("item/started", { item });
    event("item/completed", { item });
    finish("completed");
  };
  await run();
  expect(output).toContain(`Tool: ${item.type} started\n`);
  expect(output).toContain(`Tool: ${item.type} completed\n`);
  expect(output).not.toContain("private");
});

it("does not infer input from completion or foreign turns", async () => {
  streamInput = false;
  onStart = () =>
    setImmediate(() => {
      event("item/completed", { turnId: "other", item: user(correction) });
      event("item/completed", { item: user(correction.trim()) });
      finish("completed");
    });
  await run();
  expect(output).toContain("not observed");
  expect(output).toContain("reply: completed");
});

it.each(["abort", "wrong reply", "request error"])(
  "does not send after fork %s",
  async (action) => {
    onFork = () => {
      if (action === "abort") stop.abort();
      else
        child.stdout.write(
          JSON.stringify({
            id: action === "wrong reply" ? 999 : calls("thread/fork")[0]?.id,
            error: { message: "private" },
          }) + "\n",
        );
      return response;
    };
    await run();
    expect(calls("turn/start")).toHaveLength(0);
    expect(output).not.toContain("private");
    expect(output).toContain("unsent");
  },
);

it.each(["failed", "abort", "lost"])(
  "separates observed input from %s status; never resends",
  async (action) => {
    onStart = () => {
      if (action === "failed") finish("failed");
      else if (action === "lost") child.stdout.end();
      else setImmediate(() => stop.abort());
    };
    await run();
    expect(calls("turn/start")).toHaveLength(1);
    expect(output).toContain("Exact correction observed in userMessage");
    expect(output).toContain(action === "failed" ? "reply: failed" : "reply: unknown");
    expect(output).toContain("history");
    expect(output).toContain("codex resume " + fork);
  },
);
