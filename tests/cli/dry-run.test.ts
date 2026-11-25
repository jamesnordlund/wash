import { describe, it, expect, vi } from "vitest";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";

describe("--dry-run writes nothing", () => {
  it("analyzes + shows a proposal but creates no clone/manifest/backup and prints no resume", async () => {
    const { dir, originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd);

    const stdout: string[] = [];
    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        stdout.push(chunk.toString());
        return true;
      });

    const code = await run(["--input", originalPath, "--dry-run", "--heuristics-only"], deps);
    spy.mockRestore();

    expect(code).toBe(0);
    // No resume command emitted on stdout.
    expect(stdout.join("")).toBe("");

    // No artifacts anywhere: no .claude/washes under cwd, no clone in the project dir.
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
    const projectEntries = await readdir(join(dir, "project"));
    expect(projectEntries).toEqual(["sess.jsonl"]);

    await cleanIn();
    await cleanCwd();
  });
  it.each(["--dry-run", "--review"])(
    "aborts before preview or staging with cap 1 (%s)",
    async (flag) => {
      const { dir, originalPath, cleanup } = await stageInput("user-correction.jsonl");
      const cwd = join(dir, "project");
      const deps = baseDeps(cwd);
      deps.confirmReview = vi.fn().mockResolvedValue(true);
      const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        const args = ["--input", originalPath, "--force", "--token-cap", "1", flag];
        expect(await run(args, deps)).toBe(3);
        const logs = deps.lines.join("\n");
        expect(logs).toMatch(/minimum message exceeds token cap \(\d+ > 1\)/);
        expect(logs).not.toMatch(/proposed (?:replacement )?tail|review: confirm/);
        expect(deps.confirmReview).not.toHaveBeenCalled();
        expect(stdout).not.toHaveBeenCalled();
        expect(await readdir(cwd)).toEqual(["sess.jsonl"]);
      } finally {
        stdout.mockRestore();
        await cleanup();
      }
    },
  );
});
