import { describe, it, expect } from "vitest";
import { detectBoundary } from "../../src/boundary-detector/index.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { MockBackend } from "../../src/analyzer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { WashOptions } from "../../src/core/index.js";
import type { AnalyzerInput } from "../../src/analyzer/index.js";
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
    outputDir: ".claude/washes",
    dryRun: false,
    review: false,
    forceHeuristics: true,
    tokenCap: 800,
    resumeSmokeTest: false,
    deferredFlags: [],
    samples: 3,
    samplesRequested: 3,
    force: false,
    ...overrides,
  };
}

function analyzeInput(fixture: string, hints = {}): AnalyzerInput {
  return {
    transcript: parseJsonl(loadFixture(fixture), parserDeps),
    mode: "auto",
    hints,
    repoState: {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    },
  };
}

describe("detectBoundary — boundary after a user correction", () => {
  it("preserves the original request and removes the assistant over-reach onward", async () => {
    const input = analyzeInput("user-correction.jsonl");
    const proposal = await new HeuristicBackend().analyze(input);
    const decision = detectBoundary(
      proposal,
      input.transcript,
      baseOptions(),
      detectDeps,
    );
    // records: 0=user(request) 1=assistant(overreach) 2=user(correction) 3=asst
    expect(decision.preserve_through.message_index).toBe(0);
    expect(decision.remove_from.message_index).toBe(1);
  });
});

describe("detectBoundary — boundary before a repeated failed loop", () => {
  it("cuts before the loop starts", async () => {
    const input = analyzeInput("repeated-failed-loop.jsonl");
    const proposal = await new HeuristicBackend().analyze(input);
    const decision = detectBoundary(
      proposal,
      input.transcript,
      baseOptions(),
      detectDeps,
    );
    expect(decision.preserve_through.message_index).toBe(0);
    expect(decision.remove_from.message_index).toBe(1);
  });
});

describe("detectBoundary — /wash invocation excluded", () => {
  it("keeps the boundary strictly below washInvocationIndex", async () => {
    const input = analyzeInput("wash-invocation-tail.jsonl");
    expect(input.transcript.washInvocationIndex).not.toBeNull();
    const proposal = await new HeuristicBackend().analyze(input);
    const decision = detectBoundary(
      proposal,
      input.transcript,
      baseOptions(),
      detectDeps,
    );
    const washIndex = input.transcript.washInvocationIndex as number;
    expect(decision.preserve_through.message_index).toBeLessThan(washIndex);
    expect(decision.remove_from.message_index).toBeLessThan(washIndex);
  });
});

describe("detectBoundary — alternatives + low-confidence", () => {
  it("emits >=2 candidate boundaries when confidence is not high", async () => {
    // repeated-loop + a competing region yields non-high confidence when the
    // proposal carries multiple candidates.
    const input = analyzeInput("repeated-failed-loop.jsonl");
    const proposal = await new MockBackend({
      boundaryCandidates: [
        { idealIndex: 3, confidence: "medium", summary: "region a", evidence: ["a"] },
        { idealIndex: 5, confidence: "medium", summary: "region b", evidence: ["b"] },
      ],
    }).analyze(input);
    const decision = detectBoundary(
      proposal,
      input.transcript,
      baseOptions(),
      detectDeps,
    );
    expect(decision.confidence).not.toBe("high");
    const totalCandidates = 1 + decision.alternatives.length;
    expect(totalCandidates).toBeGreaterThanOrEqual(2);
  });

  it("no signal yields low confidence and a review-worthy risk", async () => {
    const input = analyzeInput("ideal-illegal-boundary.jsonl");
    const proposal = await new MockBackend({ boundaryCandidates: [] }).analyze(
      input,
    );
    const decision = detectBoundary(
      proposal,
      input.transcript,
      baseOptions(),
      detectDeps,
    );
    expect(decision.confidence).toBe("low");
    expect(decision.risks.some((r) => /review/i.test(r))).toBe(true);
  });
});

describe("detectBoundary — conservative/aggressive", () => {
  it("conservative preserves a larger prefix than aggressive", async () => {
    const input = analyzeInput("repeated-failed-loop.jsonl");
    const proposal = await new MockBackend({
      boundaryCandidates: [
        { idealIndex: 3, confidence: "medium", summary: "onset", evidence: ["x"] },
      ],
    }).analyze(input);
    const conservative = detectBoundary(
      proposal,
      input.transcript,
      baseOptions({ strategy: "conservative" }),
      detectDeps,
    );
    const aggressive = detectBoundary(
      proposal,
      input.transcript,
      baseOptions({ strategy: "aggressive" }),
      detectDeps,
    );
    expect(conservative.preserve_through.message_index).toBeGreaterThan(
      aggressive.preserve_through.message_index,
    );
  });
});
