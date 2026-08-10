import type { AnalyzerProposal } from "../../src/analyzer/index.js";
import type { BoundaryDecision } from "../../src/boundary-detector/index.js";
import type { ReconciliationClause } from "../../src/disk-reconciliation/index.js";
import type { Logger } from "../../src/core/index.js";
import type { TailDeps } from "../../src/replacement-tail/index.js";
import { rec, transcript } from "../transcript-model/fixtures.js";

export const silentLogger: Logger = {
  info() {},
  warn() {},
  error() {},
};

export function proposal(
  overrides: Partial<AnalyzerProposal> = {},
): AnalyzerProposal {
  return {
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
    boundaryCandidates: [],
    resolutionEvidence: { resolved: false, evidence: [] },
    relevantFiles: [],
    ...overrides,
  };
}

export function decision(): BoundaryDecision {
  return {
    strategy: "auto",
    selected_boundary_id: "default",
    confidence: "high",
    force_review: false,
    confidence_reasons: [],
    preserve_through: { message_index: 4, summary: "record 4 (user)" },
    remove_from: { message_index: 5, summary: "record 5 (assistant)" },
    evidence: [],
    risks: [],
    alternatives: [],
    snap_adjustment: null,
    compaction_flag: null,
    removal_fraction: 0.5,
    consequence_fraction: 0.5,
    impact: {
      records_removed: 5,
      logical_turns_removed: 2,
      user_turns_removed: 1,
      estimated_tokens_removed: 100,
      logical_turn_fraction: 0.5,
      user_turn_fraction: 0.5,
      estimated_token_fraction: 0.5,
    },
  };
}

export function cleanClause(): ReconciliationClause {
  return {
    working_tree_contains_failed_path_changes: "no",
    files: [],
    clauseText:
      "The changes from the ruled-out approach have already been reverted; the working tree is clean with respect to it.",
    offeredStash: false,
  };
}

export function failedPathClause(files: string[]): ReconciliationClause {
  return {
    working_tree_contains_failed_path_changes: "yes",
    files,
    clauseText: `The working tree currently contains partial changes from the ruled-out approach in ${files.join(", ")}. Revert or reconcile them before proceeding.`,
    offeredStash: true,
  };
}

export function tailDeps(tokenCap = 800): TailDeps {
  return {
    logger: silentLogger,
    tokenCap,
    transcript: transcript(
      Array.from({ length: 20 }, (_, index) => rec({
        index,
        type: "user",
        raw: JSON.stringify({ type: "user", index }),
      })),
    ),
  };
}
