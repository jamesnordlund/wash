import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";

describe("install and doctor subcommands", () => {
  let dir = "";

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function capture(): string[] {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      lines.push(chunk.toString());
      return true;
    });
    return lines;
  }

  const logger = { info() {}, warn() {}, error() {} };

  it("installs the slash command and refuses an implicit overwrite", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-install-"));
    const lines = capture();
    expect(await run(["install"], { cwd: dir, homeDir: dir, logger })).toBe(0);
    const target = join(dir, ".claude", "commands", "wash.md");
    expect(await readFile(target, "utf8")).toContain("wash-session");
    expect(lines.join("")).toContain(target);
    await writeFile(target, "user-owned\n");
    expect(await run(["install"], { cwd: dir, homeDir: dir, logger })).toBe(3);
    expect(await readFile(target, "utf8")).toBe("user-owned\n");
    expect(await run(["install", "--force"], { cwd: dir, homeDir: dir, logger })).toBe(0);
    expect(await readFile(target, "utf8")).toContain("wash-session");
  });

  it("doctor reports local readiness without mutating the workspace", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-doctor-"));
    const lines = capture();
    expect(await run(["doctor"], {
      cwd: dir,
      homeDir: dir,
      pathHasClaude: () => false,
      logger,
    })).toBe(0);
    const report = lines.join("");
    expect(report).toContain("claude: not found on PATH");
    expect(report).toContain("session directory: unavailable");
  });
});
