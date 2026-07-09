import { describe, it, expect, vi } from "vitest";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "../cli/helpers.js";

/**
 * `--review` output snapshot. Locks the
 * exact review report the pipeline emits to stderr so its shape (selected boundary,
 * >=2 alternatives, proposed tail) is guarded against drift. Deterministic via
 * fixed Clock/UuidGen + MockBackend and a fixed pair of medium-confidence
 * candidates.
 */
describe("--review output snapshot", () => {
  it("matches the review report snapshot", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "medium", summary: "onset a", evidence: ["ea"] },
        { idealIndex: 2, confidence: "medium", summary: "onset b", evidence: ["eb"] },
      ],
      failedHypotheses: [{ text: "rewriting the whole module", recordIndex: 1 }],
      negativeConstraints: ["rewriting instead of renaming"],
    });

    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const code = await run(["--input", originalPath, "--heuristics-only", "--review"], deps);
    spy.mockRestore();

    expect(code).toBe(0);

    // Only the review report block (deterministic across environments — no temp
    // paths in it). Filter to the review lines to keep the snapshot stable.
    const reviewLines = deps.lines.filter(
      (l) =>
        l.startsWith("--- review") ||
        l.startsWith("selected boundary:") ||
        l.includes("alternative boundary(ies)") ||
        l.trimStart().startsWith("[") ||
        l.startsWith("proposed replacement tail"),
    );
    expect(reviewLines).toMatchSnapshot();

    await cleanIn();
    await cleanCwd();
  });
});
