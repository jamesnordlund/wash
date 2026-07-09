import { describe, it, expect, vi } from "vitest";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";

function captureStdout() {
  const lines: string[] = [];
  const spy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      lines.push(chunk.toString());
      return true;
    });
  return { lines, restore: () => spy.mockRestore() };
}

const MEDIUM_CANDIDATES = [
  { idealIndex: 2, confidence: "medium" as const, summary: "onset a", evidence: ["ea"] },
  { idealIndex: 3, confidence: "medium" as const, summary: "onset b", evidence: ["eb"] },
];

describe("--review and low-confidence gating", () => {
  it("--review shows the boundary + >=2 candidates + tail, and blocks on confirm", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, { boundaryCandidates: MEDIUM_CANDIDATES });

    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--review"], deps);
    restore();

    expect(code).toBe(0);
    const out = deps.lines.join("\n");
    expect(out).toContain("review: confirm before writing");
    // >=2 alternative boundaries surfaced.
    expect(out).toContain("alternative boundary(ies)");
    expect(out).toMatch(/\[conservative\]|\[aggressive\]/);
    // The proposed replacement tail is shown.
    expect(out).toContain("proposed replacement tail");

    await cleanIn();
    await cleanCwd();
  });

  it("declining the review confirmation writes nothing (exit 3)", async () => {
    const { dir, originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, { boundaryCandidates: MEDIUM_CANDIDATES });
    deps.confirmReview = () => Promise.resolve(false);

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--review"], deps);
    restore();

    expect(code).toBe(3);
    expect(stdout.join("")).toBe("");
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
    expect(await readdir(join(dir, "project"))).toEqual(["sess.jsonl"]);

    await cleanIn();
    await cleanCwd();
  });

  it("low confidence (no signal) forces review without --review", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // No boundaryCandidates → confidence "low" → review is forced.
    const deps = baseDeps(cwd);
    let confirmCalled = false;
    deps.confirmReview = () => {
      confirmCalled = true;
      return Promise.resolve(true);
    };

    // --force bypasses the clean-session gates so the no-signal fallback boundary is
    // still produced; the point of this test is that low confidence forces review.
    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--force"], deps);
    restore();

    expect(code).toBe(0);
    expect(confirmCalled).toBe(true);
    expect(deps.lines.join("\n")).toContain("review: confirm before writing");

    await cleanIn();
    await cleanCwd();
  });
});
