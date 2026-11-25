import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";

describe("doctor subcommand", () => {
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

  it("doctor reports local readiness without mutating the workspace", async () => {
    dir = await mkdtemp(join(tmpdir(), "wash-doctor-"));
    const lines = capture();
    expect(
      await run(["doctor"], {
        cwd: dir,
        homeDir: dir,
        pathHasClaude: () => false,
        logger,
      }),
    ).toBe(0);
    const report = lines.join("");
    expect(report).toContain("claude: not found on PATH");
    expect(report).toContain("project root:");
    expect(report).toContain("session directory: unavailable");
  });
});
