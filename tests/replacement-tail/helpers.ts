import type { AnalyzerProposal } from "../../src/analyzer/index.js";
import type { ReconciliationClause } from "../../src/disk-reconciliation/index.js";
import type { TailDeps } from "../../src/replacement-tail/index.js";
import type { ParsedTranscript } from "../../src/transcript-model/index.js";
import { rec, transcript } from "../transcript-model/fixtures.js";

export function proposal(overrides: Partial<AnalyzerProposal> = {}): AnalyzerProposal {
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

export function tailDeps(tokenCap = 800): TailDeps & { transcript: ParsedTranscript } {
  return {
    tokenCap,
    transcript: transcript(
      Array.from({ length: 20 }, (_, index) =>
        rec({
          index,
          type: "user",
          raw: JSON.stringify({ type: "user", index }),
        }),
      ),
    ),
  };
}
