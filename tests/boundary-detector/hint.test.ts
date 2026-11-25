import { describe, it, expect } from "vitest";
import { detectBoundary } from "../../src/boundary-detector/index.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { WashOptions } from "../../src/core/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const parserDeps = { logger: silentLogger };
const detectDeps = { logger: silentLogger };

function baseOptions(overrides: Partial<WashOptions> = {}): WashOptions {
  return {
    mode: "auto",
    turn: null,
    strategy: "default",
    hints: {},
    input: "auto",
    projectRoot: null,
    outputDir: ".claude/washes",
    dryRun: false,
    review: false,
    forceHeuristics: true,
    tokenCap: 800,
    resumeSmokeTest: false,
    samples: 3,
    samplesRequested: 3,
    force: false,
    ...overrides,
  };
}

describe("detectBoundary — a semantic hint shifts the boundary", () => {
  it("produces a different boundary index with a hint vs. without", async () => {
    // `unresolved` has no hard signal, so without a hint the detector falls back
    // to preserving the most. A semantic hint introduces an earlier onset,
    // measurably shifting the selected boundary.
    const transcript = parseJsonl(loadFixture("unresolved.jsonl"), parserDeps);
    const repoState = {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    };

    const noHintProposal = await new HeuristicBackend().analyze({
      transcript,
      mode: "auto",
      hints: {},
      repoState,
    });
    const hintProposal = await new HeuristicBackend().analyze({
      transcript,
      mode: "auto",
      hints: { avoid: "race condition flaky" },
      repoState,
    });

    const noHint = detectBoundary(noHintProposal, transcript, baseOptions(), detectDeps);
    const withHint = detectBoundary(
      hintProposal,
      transcript,
      baseOptions({ hints: { avoid: "race condition flaky" } }),
      detectDeps,
    );

    expect(withHint.preserve_through.message_index).not.toBe(noHint.preserve_through.message_index);
    expect(withHint.strategy).toBe("hinted");
  });

  it("applies keep/avoid constraints deterministically after analyzer output", () => {
    const transcript = parseJsonl(loadFixture("unresolved.jsonl"), parserDeps);
    const proposal = {
      verifiedFacts: [],
      userInstructions: [],
      agentSpeculation: [],
      failedHypotheses: [],
      refutedHypotheses: [],
      toolObservations: [],
      testResults: [],
      codeEdits: [],
      revertedEdits: [],
      openQuestions: [],
      negativeConstraints: [],
      relevantFiles: [],
      resolutionEvidence: { resolved: false, evidence: [] },
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high" as const, summary: "model", evidence: ["model"] },
      ],
    };
    const kept = detectBoundary(
      proposal,
      transcript,
      baseOptions({ hints: { keep: "Keep digging" } }),
      detectDeps,
    );
    const avoided = detectBoundary(
      proposal,
      transcript,
      baseOptions({ hints: { avoid: "race condition" } }),
      detectDeps,
    );
    expect(kept.preserve_through.message_index).toBeGreaterThanOrEqual(2);
    expect(avoided.preserve_through.message_index).toBeLessThan(
      kept.preserve_through.message_index,
    );
    expect(kept.confidence_reasons.some((reason) => /--keep hint matched/.test(reason))).toBe(true);
  });

  it("lets since/after establish a boundary when the analyzer has no onset", () => {
    const transcript = parseJsonl(loadFixture("unresolved.jsonl"), parserDeps);
    const emptyProposal = {
      verifiedFacts: [],
      userInstructions: [],
      agentSpeculation: [],
      failedHypotheses: [],
      refutedHypotheses: [],
      toolObservations: [],
      testResults: [],
      codeEdits: [],
      revertedEdits: [],
      openQuestions: [],
      negativeConstraints: [],
      relevantFiles: [],
      resolutionEvidence: { resolved: false, evidence: [] },
      boundaryCandidates: [],
    };
    const fallback = detectBoundary(emptyProposal, transcript, baseOptions(), detectDeps);
    const since = detectBoundary(
      emptyProposal,
      transcript,
      baseOptions({ hints: { since: "race condition" } }),
      detectDeps,
    );
    const after = detectBoundary(
      emptyProposal,
      transcript,
      baseOptions({ hints: { after: "race condition" } }),
      detectDeps,
    );
    expect(since.preserve_through.message_index).toBeLessThan(
      fallback.preserve_through.message_index,
    );
    expect(after.preserve_through.message_index).toBeGreaterThanOrEqual(
      since.preserve_through.message_index,
    );
  });
});
