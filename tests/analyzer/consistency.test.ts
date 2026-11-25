import { describe, it, expect, vi } from "vitest";
import { ClaudeCliBackend, type RunClaudeProcess } from "../../src/analyzer/claude-cli.js";
import { clusterOnsets, consensusCluster, sampleOnset } from "../../src/analyzer/consistency.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { detectBoundary } from "../../src/boundary-detector/index.js";
import type { AnalyzerInput, AnalyzerProposal } from "../../src/analyzer/index.js";
import type { WashOptions } from "../../src/core/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const parserDeps = { logger: silentLogger };

function inputFor(fixture: string, samples: number): AnalyzerInput {
  const base = loadFixture(fixture).trimEnd().split("\n");
  for (let i = base.length; i < 180; i++) {
    base.push(
      JSON.stringify({
        type: "user",
        uuid: `pad-${i}`,
        parentUuid: null,
        sessionId: "padded-session",
        version: "2.1.220",
        userType: "external",
        isSidechain: false,
        message: { role: "user", content: `padding record ${i}` },
      }),
    );
  }
  return {
    transcript: parseJsonl(base.join("\n") + "\n", parserDeps),
    mode: "auto",
    hints: {},
    repoState: {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    },
    samples,
  };
}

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
    forceHeuristics: false,
    tokenCap: 800,
    resumeSmokeTest: false,
    samples: 3,
    samplesRequested: 3,
    force: false,
    ...overrides,
  };
}

/** A canned model envelope proposing a single onset at `idealIndex`. */
function envelope(idealIndex: number, evidence = `onset ${idealIndex}`): string {
  return JSON.stringify({
    boundaryCandidates: [
      { idealIndex, confidence: "medium", summary: `onset ${idealIndex}`, evidence: [evidence] },
    ],
    verifiedFacts: [],
    openQuestions: [],
    negativeConstraints: [],
    resolutionEvidence: { resolved: false, evidence: [] },
    relevantFiles: [],
  });
}

function ok(stdout: string) {
  return { stdout, stderr: "", code: 0 };
}

/** A fake runner that returns the queued outputs in call order (one per sample). */
function queuedRunner(outputs: string[]): RunClaudeProcess {
  let i = 0;
  return vi.fn<RunClaudeProcess>(async () => ok(outputs[i++] ?? "garbage {{{"));
}

describe("clusterOnsets — single-linkage at τ=3", () => {
  it("splits onsets whose gap exceeds τ and merges those within τ", () => {
    // Worked example: [33,155,156] -> {33} and {155,156}.
    const clusters = clusterOnsets([33, 156, 155]);
    expect(clusters.map((c) => c.onsets)).toEqual([[33], [155, 156]]);
  });

  it("lower-median is the representative (stays an actual onset)", () => {
    const clusters = clusterOnsets([10, 11, 12]);
    expect(clusters[0].representative).toBe(11);
    // Even count -> lower median.
    const even = clusterOnsets([20, 21]);
    expect(even[0].representative).toBe(20);
  });

  it("all onsets within τ collapse to one cluster", () => {
    expect(clusterOnsets([50, 51, 52]).length).toBe(1);
  });

  it("maximal disagreement yields singleton clusters", () => {
    expect(clusterOnsets([8, 33, 96]).map((c) => c.onsets)).toEqual([[8], [33], [96]]);
  });
});

describe("consensusCluster — largest cluster; ties break to the earlier median", () => {
  it("picks the largest cluster", () => {
    const clusters = clusterOnsets([33, 155, 156]);
    const consensus = consensusCluster(clusters)!;
    expect(consensus.onsets).toEqual([155, 156]);
    expect(consensus.representative).toBe(155);
  });

  it("breaks a size tie toward the earlier median", () => {
    // Two singletons far apart -> tie; earlier (8) wins.
    const clusters = clusterOnsets([8, 96]);
    const consensus = consensusCluster(clusters)!;
    expect(consensus.representative).toBe(8);
  });
});

describe("sampleOnset — earliest onset among a sample's candidates", () => {
  it("returns the minimum idealIndex; null when no candidates", () => {
    const p = { boundaryCandidates: [{ idealIndex: 9 }, { idealIndex: 4 }] } as AnalyzerProposal;
    expect(sampleOnset(p)).toBe(4);
    expect(sampleOnset({ boundaryCandidates: [] } as unknown as AnalyzerProposal)).toBeNull();
  });
});

describe("ClaudeCliBackend.analyze — self-consistency ensemble", () => {
  it("tight cluster (K=3 unanimous) → agreement=1, high strength, one consensus candidate", async () => {
    const runner = queuedRunner([envelope(50), envelope(51), envelope(52)]);
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl", 3));

    expect(runner).toHaveBeenCalledTimes(3);
    expect(proposal.sampleCount).toBe(3);
    expect(proposal.agreement).toBe(1);
    // One consensus candidate (no non-consensus clusters).
    expect(proposal.boundaryCandidates.length).toBe(1);
    const consensus = proposal.boundaryCandidates[0];
    expect(consensus.idealIndex).toBe(51); // lower-median of 50,51,52
    expect(consensus.strength).toBe(1);
    expect(consensus.support).toBe(1);
    expect(consensus.sampleVotes).toBe(3);
  });

  it("2-of-3 majority (worked example {33,155,156}) → agreement≈0.67, consensus at the majority median", async () => {
    const runner = queuedRunner([envelope(33), envelope(156), envelope(155)]);
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl", 3));

    expect(proposal.sampleCount).toBe(3);
    expect(proposal.agreement).toBeCloseTo(2 / 3, 5);
    const consensus = proposal.boundaryCandidates[0];
    expect(consensus.idealIndex).toBe(155);
    expect(consensus.support).toBe(1);
    expect(consensus.sampleVotes).toBe(2);
    // The minority cluster {33} is carried as an additional (lower-strength) candidate.
    const minority = proposal.boundaryCandidates.slice(1);
    expect(minority.map((c) => c.idealIndex)).toEqual([33]);
    expect(minority[0].sampleVotes).toBe(1);
  });

  it("scattered onsets {8,33,156} → three singleton clusters → agreement≈0.33", async () => {
    const runner = queuedRunner([envelope(8), envelope(33), envelope(156)]);
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl", 3));

    expect(proposal.agreement).toBeCloseTo(1 / 3, 5);
    // Consensus is the earliest singleton (tie-break earlier median).
    expect(proposal.boundaryCandidates[0].idealIndex).toBe(8);
    // Two disagreement clusters recorded as alternatives.
    expect(proposal.boundaryCandidates.slice(1).map((c) => c.idealIndex)).toEqual([33, 156]);
  });

  it("counts an invalid sample against all-requested consensus", async () => {
    // Sample 1: valid. Sample 2: invalid, invalid (repair fails) -> dropped.
    // Sample 3: valid. validSamples = 2, both onsets tight -> agreement = 1.
    const runner = queuedRunner([
      envelope(50),
      "garbage {{{", // sample 2 attempt(false)
      "still garbage {{{", // sample 2 attempt(true) repair
      envelope(51),
    ]);
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl", 3));

    expect(proposal.sampleCount).toBe(3);
    expect(proposal.agreement).toBeCloseTo(2 / 3, 5);
    expect(proposal.sampling?.invalidSamples).toBe(1);
    expect(proposal.sampling?.schemaValidSamples).toBe(2);
    expect(proposal.boundaryCandidates[0].idealIndex).toBe(50); // lower-median of 50,51
  });

  it("counts a schema-valid clean sample against onset consensus", async () => {
    const clean = JSON.stringify({
      boundaryCandidates: [],
      verifiedFacts: [],
      openQuestions: [],
      negativeConstraints: [],
      resolutionEvidence: { resolved: false, evidence: [] },
      relevantFiles: [],
    });
    const runner = queuedRunner([envelope(50), clean, envelope(51)]);
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl", 3));
    expect(proposal.agreement).toBeCloseTo(2 / 3, 5);
    expect(proposal.sampling?.cleanSamples).toBe(1);
    expect(proposal.sampling?.onsetSamples).toBe(2);
    expect(proposal.sampling?.consensusFractionOfValid).toBeCloseTo(2 / 3, 5);
  });

  it("all samples invalid → heuristic fallback with zero-agreement diagnostics", async () => {
    const runner = vi.fn<RunClaudeProcess>(async () => ok("garbage {{{"));
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl", 3));

    // 3 samples × (attempt + repair) = 6 runner calls, then heuristic fallback.
    expect(runner).toHaveBeenCalledTimes(6);
    expect(proposal.agreement).toBe(0);
    expect(proposal.sampling?.invalidSamples).toBe(3);
    const heuristic = await new HeuristicBackend().analyze(inputFor("user-correction.jsonl", 3));
    expect(proposal.boundaryCandidates).toEqual(heuristic.boundaryCandidates);
  });

  it("no real process is spawned — only the injected runner runs", async () => {
    const runner = queuedRunner([envelope(50), envelope(51), envelope(52)]);
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    await backend.analyze(inputFor("user-correction.jsonl", 3));
    for (const call of (runner as ReturnType<typeof vi.fn>).mock.calls) {
      expect(call[0]).toEqual(
        expect.arrayContaining([
          "--safe-mode",
          "-p",
          "--tools",
          "",
          "--strict-mcp-config",
          "--disable-slash-commands",
          "--no-session-persistence",
          "--no-chrome",
          "--json-schema",
        ]),
      );
    }
  });
});

describe("ensemble → detectBoundary — disagreement forces review", () => {
  it("low agreement on the proposal forces review through calibration (guard)", () => {
    const transcript = parseJsonl(loadFixture("repeated-failed-loop.jsonl"), parserDeps);
    const proposal: AnalyzerProposal = {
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
      boundaryCandidates: [
        {
          idealIndex: 1,
          confidence: "low",
          summary: "consensus",
          evidence: ["e"],
          strength: 1 / 3,
          support: 1,
        },
        {
          idealIndex: 3,
          confidence: "low",
          summary: "alt",
          evidence: ["e2"],
          strength: 1 / 3,
          support: 1,
        },
      ],
      resolutionEvidence: { resolved: false, evidence: [] },
      relevantFiles: [],
      agreement: 1 / 3,
      sampleCount: 3,
    };
    const decision = detectBoundary(proposal, transcript, baseOptions(), { logger: silentLogger });
    expect(decision.force_review).toBe(true);
    expect(decision.confidence).not.toBe("high");
    expect(decision.confidence_reasons.some((r) => /samples disagree, review forced/.test(r))).toBe(
      true,
    );
    // The minority cluster is recorded as an alternative.
    expect(decision.alternatives.some((a) => /disagreement-onset/.test(a.boundary_id))).toBe(true);
  });

  it("strong agreement (0.67 ≥ 0.5) does NOT force review on agreement grounds", () => {
    const transcript = parseJsonl(loadFixture("repeated-failed-loop.jsonl"), parserDeps);
    const proposal: AnalyzerProposal = {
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
      boundaryCandidates: [
        {
          idealIndex: 1,
          confidence: "medium",
          summary: "consensus",
          evidence: ["e"],
          strength: 2 / 3,
          support: 2,
        },
      ],
      resolutionEvidence: { resolved: false, evidence: [] },
      relevantFiles: [],
      agreement: 2 / 3,
      sampleCount: 3,
    };
    const decision = detectBoundary(proposal, transcript, baseOptions(), { logger: silentLogger });
    expect(decision.confidence_reasons.some((r) => /samples disagree/.test(r))).toBe(false);
  });
});
