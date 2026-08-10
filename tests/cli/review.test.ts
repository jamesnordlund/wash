import { describe, it, expect, vi } from "vitest";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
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

describe("--review and non-high-confidence gating", () => {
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

  it("medium confidence requires review without --review", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, { boundaryCandidates: MEDIUM_CANDIDATES });
    let confirmCalled = false;
    deps.confirmReview = () => {
      confirmCalled = true;
      return Promise.resolve(true);
    };
    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only"], deps)).toBe(0);
    restore();
    expect(confirmCalled).toBe(true);
    await cleanIn();
    await cleanCwd();
  });

  it("requires review even for a high-confidence decision", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [{
        idealIndex: 40,
        confidence: "high",
        summary: "corroborated onset",
        evidence: ["user correction", "failed test"],
        strength: 1,
        support: 2,
        distinctSignalClasses: 2,
      }],
    });
    let confirmCalled = false;
    deps.confirmReview = async () => {
      confirmCalled = true;
      return true;
    };
    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only", "--force"], deps)).toBe(0);
    restore();
    expect(confirmCalled).toBe(true);
    await cleanIn();
    await cleanCwd();
  });

  it("applies a selected legal boundary and records edited claims as reviewer-owned", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: MEDIUM_CANDIDATES,
      failedHypotheses: [{
        text: "rewrite the entire module",
        recordIndex: 1,
        evidence: "assistant proposal",
      }],
    });
    deps.reviewWash = async (decision, tail) => ({
      approved: true,
      boundaryId: decision.alternatives.find((item) => item.boundary_id === "conservative")?.boundary_id,
      claimEdits: [{
        claimId: tail.claims[0].id,
        text: "preserve the existing module structure",
      }],
    });

    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only"], deps)).toBe(0);
    restore();
    const washes = join(cwd, ".claude", "washes");
    const manifestName = (await readdir(washes)).find((entry) => entry.endsWith("-wash.json"))!;
    const manifest = JSON.parse(await readFile(join(washes, manifestName), "utf8"));
    expect(manifest.boundary.selected_boundary_id).toBe("conservative");
    expect(manifest.replacement_tail.synthetic_user_message).toContain(
      "preserve the existing module structure",
    );
    expect(manifest.evidence_backed_claims).toEqual([
      expect.objectContaining({ origin: "reviewer", evidence: [] }),
    ]);

    await cleanIn();
    await cleanCwd();
  });
});
