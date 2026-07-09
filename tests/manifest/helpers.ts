import type { ManifestContext } from "../../src/manifest/index.js";
import type { Clock, Logger } from "../../src/core/index.js";

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export function fixedClock(iso = "2026-07-07T21:14:33.000Z"): Clock {
  const d = new Date(iso);
  return { now: () => d };
}

export function manifestContext(
  overrides: Partial<ManifestContext> = {},
): ManifestContext {
  const base: ManifestContext = {
    mode: "auto",
    source: {
      kind: "jsonl",
      originalPath: "/home/u/.claude/projects/-p/src-session.jsonl",
      sessionId: "src-session-id",
    },
    clone: {
      clonePath: "/home/u/.claude/projects/-p/new-uuid.jsonl",
      newSessionId: "new-uuid",
    },
    decision: {
      strategy: "auto",
      selected_boundary_id: "default",
      confidence: "high",
      force_review: false,
      confidence_reasons: [],
      preserve_through: { message_index: 4, summary: "record 4 (user)" },
      remove_from: { message_index: 5, summary: "record 5 (assistant)" },
      evidence: ["first user correction at record 5"],
      risks: [],
      alternatives: [],
      snap_adjustment: null,
      compaction_flag: null,
      removal_fraction: 0.5,
    },
    tail: {
      syntheticUserMessage: "I have already ruled out the state-machine rewrite.",
      syntheticAssistantMessage:
        "Understood. I will treat the ruled-out paths as constraints.",
      recordsWritten: 2,
      tokenEstimate: 42,
      mode: "open",
    },
    proposal: {
      verifiedFacts: [
        { text: "zero runtime deps is required", recordIndex: 2, evidence: "user statement" },
      ],
      userInstructions: [],
      agentSpeculation: [],
      failedHypotheses: [
        { text: "state-machine rewrite", recordIndex: 6, evidence: "tests failed" },
      ],
      refutedHypotheses: [],
      toolObservations: [],
      testResults: [{ command: "npm test", result: "pass", recordIndex: 8 }],
      codeEdits: [],
      revertedEdits: [],
      openQuestions: ["snap forward or backward on ties?"],
      negativeConstraints: ["adding a runtime dependency"],
      boundaryCandidates: [],
      resolutionEvidence: { resolved: false, evidence: [] },
      relevantFiles: ["src/parser.ts"],
    },
    repo: {
      branch: "main",
      git_status: " M src/parser.ts",
      changed_files: ["src/parser.ts"],
      recent_commits: ["abc123 initial"],
      isRepo: true,
    },
    reconciliation: {
      working_tree_contains_failed_path_changes: "yes",
      files: ["src/parser.ts"],
      clauseText:
        "The working tree currently contains partial changes from the ruled-out approach in src/parser.ts. Revert or reconcile them before proceeding.",
      offeredStash: true,
    },
    fingerprint: { cli_version: "1.2.3", observed_record_types: ["user", "assistant"] },
  };
  return { ...base, ...overrides };
}
