import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import process from "node:process";
import { washClaude } from "../../src/cli/claude.js";
import { washCodex } from "../../src/cli/codex.js";

vi.mock("node:os", async (load) => ({
  ...(await load<typeof import("node:os")>()),
  homedir: () => home,
}));
vi.mock("node:process", () => ({
  default: Object.assign(new EventEmitter(), {
    cwd: () => workspace,
    env: {},
    stdin: { isTTY: true },
    stdout: { isTTY: true },
    stderr: { isTTY: true, write: vi.fn() },
  }),
}));
vi.mock("../../src/cli/claude.js", () => ({ washClaude: vi.fn() }));
vi.mock("../../src/cli/codex.js", () => ({ washCodex: vi.fn() }));

const root = mkdtempSync(join(tmpdir(), "wash-state-"));
const workspace = join(root, "workspace");
const alias = join(root, "alias");
mkdirSync(workspace);
symlinkSync(workspace, alias, "junction");
let home = root;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const id = "12345678-0000-4000-8000-123456789abc";
async function run(...args: string[]) {
  process.argv = ["node", "bin.js", ...args];
  vi.resetModules();
  await import("../../src/cli/bin.js");
}

afterEach(() => {
  vi.clearAllMocks();
  home = root;
  process.env = {};
  process.exitCode = undefined;
  process.stdin.isTTY = true;
});

it("only accepts an explicit native host and one full UUID", async () => {
  for (const args of [
    [],
    ["preview", id],
    ["claude"],
    ["codex", "--help"],
    ["claude", id, "--force"],
    ["codex", id.slice(1)],
    ["claude", id + "\n"],
  ]) {
    await run(...args);
    expect(process.exitCode).toBe(1);
  }
  expect(vi.mocked(process.stderr.write).mock.calls[0]?.[0]).toMatchSnapshot();
  expect(washClaude).not.toHaveBeenCalled();
  expect(washCodex).not.toHaveBeenCalled();
});

it("refuses piped input before consulting either host", async () => {
  process.stdin.isTTY = false;
  await run("claude", id);
  expect(washClaude).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it.each([
  ["claude", "CLAUDE_CONFIG_DIR"],
  ["codex", "CODEX_HOME"],
])("refuses %s state in the workspace before dispatch", async (host, key) => {
  for (const path of [workspace, "new-state", join(alias, "missing", "child")]) {
    process.env[key] = path;
    await run(host, id);
  }
  delete process.env[key];
  home = workspace;
  await run(host, id);
  expect(washClaude).not.toHaveBeenCalled();
  expect(washCodex).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
  expect(process.stderr.write).toHaveBeenCalledTimes(4);
});

it.each(["claude", "codex"])(
  "dispatches %s once in this workspace and removes handlers",
  async (host) => {
    await run(host, id);
    const handler = host === "claude" ? washClaude : washCodex;
    expect(handler).toHaveBeenCalledExactlyOnceWith(id, workspace, expect.any(AbortSignal));
    expect(process.listenerCount("SIGINT")).toBe(0);
    expect(process.listenerCount("SIGTERM")).toBe(0);
  },
);
