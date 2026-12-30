import { EventEmitter } from "node:events";
import { delimiter, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { washClaude } from "../../src/cli/claude.js";
import { reviewTerminal } from "../../src/cli/review.js";

const api = vi.hoisted(() => ({
  getSessionInfo: vi.fn(),
  getSessionMessages: vi.fn(),
  forkSession: vi.fn(),
  executable: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => api);
vi.mock("node:child_process", () => ({ spawn: api.spawn }));
vi.mock("node:fs", () => ({
  statSync: api.executable,
  accessSync: vi.fn(),
  constants: { X_OK: 1 },
}));
vi.mock("../../src/cli/review.js", () => ({ reviewTerminal: vi.fn() }));

const id = (n: number) => "12345678-1234-4000-a000-" + String(n).padStart(12, "0");
const session = id(0);
const fork = id(99);
const dir = process.cwd();
const correction = "--flag '$(no)' \n\n last ";
const choice = { cutId: id(6), correction };
function row(n: number, role: string, content: unknown, response?: string, stop?: string) {
  return {
    uuid: id(n),
    session_id: session,
    type: role,
    parent_agent_id: null,
    parent_tool_use_id: null,
    message: { role, content, id: response, stop_reason: stop },
  };
}
const text = (value: string) => [{ type: "text", text: value }];
const history = [
  row(1, "user", "question"),
  row(2, "assistant", text("checking"), "call", "tool_use"),
  row(3, "assistant", [{ type: "tool_use", id: "c" }], "call", "tool_use"),
  row(4, "user", [{ type: "tool_result", tool_use_id: "c" }]),
  row(5, "assistant", text("one"), "answer", "end_turn"),
  row(6, "assistant", text("two"), "answer", "end_turn"),
  row(7, "user", text("omit")),
  row(8, "assistant", text("later"), "later", "end_turn"),
];
const run = (stop = new AbortController()) => washClaude(session, dir, stop.signal);
let output = "";
const events = (...args: unknown[]) => {
  const child = new EventEmitter();
  queueMicrotask(() => {
    if (args[0] !== "error") child.emit("spawn");
    child.emit(String(args[0]), ...args.slice(1));
  });
  return child;
};

beforeEach(() => {
  output = "";
  vi.stubEnv("PATH", resolve(dir, "..", "native tools"));
  vi.spyOn(process.stderr, "write").mockImplementation((data) => {
    output += data;
    return true;
  });
  api.executable.mockReturnValue({ isFile: () => true });
  api.getSessionInfo.mockResolvedValue({ sessionId: session, cwd: dir });
  api.getSessionMessages.mockResolvedValue(history);
  api.forkSession.mockResolvedValue({ sessionId: fork });
  vi.mocked(reviewTerminal).mockResolvedValue(choice);
  api.spawn.mockImplementation(() => events("close", 0, null));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  process.exitCode = undefined;
});

it("selects only final fragments, rereads and hands the fork literal argv once", async () => {
  await run();
  expect(api.getSessionMessages).toHaveBeenCalledTimes(2);
  expect(api.getSessionMessages).toHaveBeenCalledWith(session, {
    dir,
    includeSystemMessages: true,
  });
  const cuts = vi.mocked(reviewTerminal).mock.calls[0]![1].cuts;
  expect(cuts.map(({ id }) => id)).toEqual([id(6), id(8)]);
  expect(cuts[0]?.retained).toMatch(/user.*question.*assistant.*one.*two/);
  expect(cuts[0]?.omitted).toContain("omit");
  expect(cuts[1]?.omitted).toBeNull();
  expect(api.forkSession).toHaveBeenCalledExactlyOnceWith(session, { dir, upToMessageId: id(6) });
  expect(api.spawn).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/claude(?:\.exe)?$/),
    ["--resume", fork, "--", correction],
    { cwd: dir, stdio: "inherit" },
  );
  expect(output).toContain("handover");
  expect(output).toContain("delivery");
  expect(output).not.toContain("claude --resume");
  expect(output).not.toContain(correction);
});

const system = { ...row(10, "system", undefined), message: undefined };
const prompt = row(9, "user", "C");
const reply = row(12, "assistant", text("later answer"), "C", "end_turn");
const image = {
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "private" },
};
const error = row(12, "assistant", text("private error"), "C", "stop_sequence");
const refusal = row(10, "assistant", [], "C", "refusal");
const partialBatch = [
  prompt,
  row(
    13,
    "assistant",
    [
      { type: "tool_use", id: "a" },
      { type: "tool_use", id: "b" },
    ],
    "batch",
    "tool_use",
  ),
  row(14, "user", [{ type: "tool_result", tool_use_id: "a" }]),
];

it.each([
  ["opaque system notice", [system, prompt, reply], "system message"],
  ["partial after notice", [system, prompt], "system message"],
  ["unanswered image", [row(9, "user", [image])], "user (non-text content)"],
  ["unfinished prompt", [prompt], 'user "C"'],
  ["unfinished answer", [prompt, row(10, "assistant", text("x"), "C")], 'user "C"'],
  ["extra input", [prompt, row(10, "user", "more input")], 'user "C"'],
  ["partial tool batch", partialBatch, 'user "C"'],
  ["split tool batch", [...partialBatch, reply], 'user "C"'],
  ["opaque body", [prompt, { ...reply, message: null }], 'user "C"'],
  ["assistant without prompt", [reply], "assistant message"],
  ["stop sequence", [prompt, error], 'user "C"'],
  ["API error", [prompt, system, { ...system, uuid: id(11) }, error], 'user "C"'],
  ["refusal", [prompt, refusal], 'user "C"'],
  ["reused discarded ID", [prompt, refusal, { ...system, uuid: id(11) }, error], 'user "C"'],
  ["image input", [row(9, "user", [image]), reply], "user (non-text content)"],
  ["image answer", [prompt, row(10, "assistant", [image], "C", "end_turn")], 'user "C"'],
] as const)("keeps only earlier answers before %s", async (_name, tail, omitted) => {
  api.getSessionMessages.mockResolvedValue([...history, ...tail]);
  vi.mocked(reviewTerminal).mockResolvedValue({ ...choice, cutId: id(8) });
  await run();
  expect(reviewTerminal).toHaveBeenCalledOnce();
  const { cuts } = vi.mocked(reviewTerminal).mock.calls[0]![1];
  expect(cuts.map((cut) => cut.id)).toEqual([id(6), id(8)]);
  expect(cuts[1]?.omitted).toBe(omitted);
  expect(api.forkSession).toHaveBeenCalledExactlyOnceWith(session, { dir, upToMessageId: id(8) });
  expect(output).not.toContain("private");
});

it.each([
  ["unsupported final fragment", [row(9, "assistant", [image], "later", "end_turn")]],
  ["unfinished final fragment", [row(9, "assistant", text("more"), "later")]],
  ["separated fragment", [system, row(11, "assistant", text("x"), "later", "end_turn")]],
  ["reused response", [prompt, row(11, "assistant", text("x"), "later", "end_turn")]],
] as const)("excludes %s, preserving independent cuts", async (_name, tail) => {
  api.getSessionMessages.mockResolvedValue([...history, ...tail]);
  vi.mocked(reviewTerminal).mockResolvedValue({ ...choice, cutId: id(8) });
  await run();
  expect(vi.mocked(reviewTerminal).mock.calls[0]![1].cuts.map((cut) => cut.id)).toEqual([id(6)]);
  expect(api.forkSession).not.toHaveBeenCalled();
});

it("revalidates even undisplayed contents after a system barrier", async () => {
  const changed = structuredClone(reply);
  api.getSessionMessages.mockResolvedValue([...history, system, prompt, changed]);
  vi.mocked(reviewTerminal).mockImplementation(async () => {
    changed.message.content = "changed";
    return choice;
  });
  await run();
  expect(api.getSessionMessages).toHaveBeenCalledTimes(2);
  expect(api.forkSession).not.toHaveBeenCalled();
});

it.each([
  ["compacted view", [system, ...history]],
  ["split tool batch", [...partialBatch, reply]],
  [
    "tool results across a system row",
    [...partialBatch, system, row(15, "user", [{ type: "tool_result", tool_use_id: "b" }]), reply],
  ],
  ["foreign session after notice", [...history, system, { ...reply, session_id: fork }]],
  ["repeated UUID after notice", [...history, system, prompt, { ...reply, uuid: id(6) }]],
  ["unknown ancestry", [...history, system, prompt, { ...reply, parent_tool_use_id: "x" }]],
  ["reused tool response", [...history, system, row(11, "assistant", text("x"), "call")]],
  ["open tool", history.slice(0, 3)],
  ["missing result", history.filter(({ uuid }) => uuid !== id(4))],
  ["partial", history.slice(0, 4)],
  [
    "reused response",
    [...history.slice(0, 7), row(8, "assistant", text("x"), "answer", "end_turn")],
  ],
  ["subagent", [{ ...history[0], parent_agent_id: "other" }, ...history.slice(1)]],
  ["compaction", [{ type: "system", uuid: id(15), session_id: session }, ...history]],
  ["wrong session", [{ ...history[0], session_id: fork }, ...history.slice(1)]],
])("refuses %s before review", async (_name, rows) => {
  api.getSessionMessages.mockResolvedValue(rows);
  await run();
  expect(reviewTerminal).not.toHaveBeenCalled();
  expect(api.forkSession).not.toHaveBeenCalled();
});

it("skips relative PATH entries and Windows current-drive roots", async () => {
  vi.stubEnv(
    "PATH",
    ["", ".", "bin", ...(process.platform === "win32" ? ["\\local", "C:bin"] : [])].join(delimiter),
  );
  await run();
  expect(api.executable).not.toHaveBeenCalled();
  expect(api.getSessionInfo).not.toHaveBeenCalled();
  expect(api.spawn).not.toHaveBeenCalled();
});

it.each(["unavailable", "changed", "workspace", "edit", "cancel", "split"])(
  "does not fork on %s",
  async (action) => {
    if (action === "unavailable") api.executable.mockReturnValue(undefined);
    if (action === "changed")
      vi.mocked(reviewTerminal).mockImplementation(async () => {
        vi.stubEnv("PATH", resolve(dir, "..", "other"));
        return choice;
      });
    if (action === "workspace")
      api.getSessionInfo.mockResolvedValue({ sessionId: session, cwd: "/other" });
    if (action === "edit") {
      const rows = structuredClone(history);
      api.getSessionMessages.mockResolvedValue(rows);
      vi.mocked(reviewTerminal).mockImplementation(async () => {
        rows[0]!.message.content = "changed";
        return choice;
      });
    }
    if (action === "split")
      vi.mocked(reviewTerminal).mockResolvedValue({ ...choice, cutId: id(5) });
    if (action === "cancel") vi.mocked(reviewTerminal).mockResolvedValue(undefined);
    await run();
    expect(api.forkSession).not.toHaveBeenCalled();
    expect(api.spawn).not.toHaveBeenCalled();
  },
);

it.each(["same", "bad", "lost", "abort"])(
  "does not hand over after %s fork response",
  async (action) => {
    const stop = new AbortController();
    api.forkSession.mockImplementation(async () => {
      if (action === "lost") throw new Error("private");
      if (action === "abort") stop.abort();
      return { sessionId: action === "same" ? session : action === "bad" ? "--evil" : fork };
    });
    await run(stop);
    expect(api.spawn).not.toHaveBeenCalled();
    expect(output).not.toMatch(/private|evil/);
    expect(output).toContain(action === "abort" ? "claude --resume " + fork : "history");
  },
);

it.each(["error", "exit", "signal"])("preserves the ID after handover %s", async (action) => {
  api.spawn.mockImplementation(() =>
    action === "error"
      ? events("error", new Error("private"))
      : events("close", action === "exit" ? 1 : null, action === "exit" ? null : "SIGTERM"),
  );
  await run();
  expect(output).toContain(fork);
  if (action === "error") expect(output).toContain("claude --resume " + fork);
  else expect(output).not.toContain("claude --resume");
  expect(output).not.toMatch(/private|--flag/);
  expect(output).toMatch(action === "error" ? /unsent/ : /uncertain/);
  expect(api.spawn).toHaveBeenCalledTimes(1);
});

it("stops an interactive child on abort without inferring non-launch", async () => {
  const stop = new AbortController();
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
  api.spawn.mockImplementation(() => {
    queueMicrotask(() => {
      child.emit("spawn");
      stop.abort();
      child.emit("close", null, "SIGTERM");
    });
    return child;
  });
  await run(stop);
  expect(child.kill).toHaveBeenCalledOnce();
  expect(output).toMatch(/uncertain.*Inspect native history/);
  expect(output).not.toMatch(/unsent|claude --resume/);
});
