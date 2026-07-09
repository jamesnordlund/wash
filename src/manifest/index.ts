import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clock, Confidence, Logger, WashMode } from "../core/index.js";
import { redactSecrets } from "../core/index.js";
import type { AnalyzerProposal } from "../analyzer/index.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";
import type { RepoState } from "../repo-state/index.js";
import type { ReconciliationClause } from "../disk-reconciliation/index.js";
import { washTimestamp } from "./timestamp.js";
import { renderMarkdown } from "./markdown.js";

export { washTimestamp } from "./timestamp.js";

/**
 * The parts of `SessionSource` / `CloneResult` the manifest renders. Declared
 * structurally so the manifest does not depend on those modules' full surface;
 * real objects from `session-discovery` / `clone-writer` are structurally
 * compatible when the pipeline wires them.
 */
export interface ManifestSource {
  kind: "jsonl" | "export" | "stdin";
  originalPath: string | null;
  sessionId?: string | null;
}
export interface ManifestClone {
  clonePath: string;
  newSessionId: string;
}

export interface ManifestContext {
  mode: WashMode;
  source: ManifestSource;
  clone: ManifestClone;
  decision: BoundaryDecision;
  tail: ReplacementTail;
  proposal: AnalyzerProposal;
  repo: RepoState;
  reconciliation: ReconciliationClause;
  fingerprint: { cli_version: string | null; observed_record_types: string[] };
}

export interface WashManifest {
  version: "0.1";
  created_at: string;
  mode: WashMode;
  source_session: {
    type: "jsonl" | "export" | "api" | "unknown";
    path: string | null;
    session_id: string | null;
  };
  whitewashed_session: {
    path: string | null;
    session_id: string | null;
    resume_command: string | null;
  };
  boundary: {
    strategy: BoundaryDecision["strategy"];
    confidence: Confidence;
    force_review: boolean;
    confidence_reasons: string[];
    preserve_through: { message_index: number; summary: string };
    remove_from: { message_index: number; summary: string };
    evidence: string[];
    risks: string[];
    alternatives: { boundary_id: string; description: string; tradeoff: string }[];
  };
  replacement_tail: {
    synthetic_user_message: string;
    synthetic_assistant_message: string | null;
    records_written: number;
    active_context_mentions_prior_agent_failure: boolean;
  };
  verified_facts: { claim: string; evidence: string; confidence: Confidence }[];
  failed_paths_to_avoid: {
    path: string;
    why_bad: string;
    evidence: string;
    repo_cleanup_needed: "yes" | "no" | "unknown";
  }[];
  corrected_conclusions: {
    wrong_conclusion: string;
    corrected_conclusion: string;
    evidence: string;
  }[];
  open_questions: string[];
  relevant_files: string[];
  commands_and_tests: {
    command: string;
    result: "pass" | "fail" | "unknown";
    notes: string;
  }[];
  repo_state: {
    branch: string | null;
    git_status: string | null;
    changed_files: string[];
    recent_commits: string[];
  };
  schema_fingerprint: { cli_version: string | null; observed_record_types: string[] };
  disk_reconciliation: {
    working_tree_contains_failed_path_changes: "yes" | "no" | "unknown";
    action_taken: "none" | "user_reverted" | "stashed" | "kept";
    described_in_replacement_tail: boolean;
  };
  distillation: {
    prefix_distilled: boolean;
    tail_replaced: boolean;
    happy_path_rewrite: boolean;
  };
}

function sourceType(kind: ManifestSource["kind"]): WashManifest["source_session"]["type"] {
  if (kind === "jsonl") return "jsonl";
  if (kind === "export") return "export";
  return "unknown";
}

export function buildManifest(ctx: ManifestContext): WashManifest {
  const { proposal, decision, tail, repo, reconciliation } = ctx;

  return {
    version: "0.1",
    created_at: new Date(0).toISOString(), // overwritten by writeManifest via the clock
    mode: ctx.mode,
    source_session: {
      type: sourceType(ctx.source.kind),
      path: ctx.source.originalPath,
      session_id: ctx.source.sessionId ?? null,
    },
    whitewashed_session: {
      path: ctx.clone.clonePath,
      session_id: ctx.clone.newSessionId,
      resume_command: `claude --resume ${ctx.clone.newSessionId}`,
    },
    boundary: {
      strategy: decision.strategy,
      confidence: decision.confidence,
      force_review: decision.force_review,
      confidence_reasons: decision.confidence_reasons,
      preserve_through: {
        message_index: decision.preserve_through.message_index,
        summary: decision.preserve_through.summary,
      },
      remove_from: {
        message_index: decision.remove_from.message_index,
        summary: decision.remove_from.summary,
      },
      evidence: decision.evidence,
      risks: decision.risks,
      alternatives: decision.alternatives,
    },
    replacement_tail: {
      synthetic_user_message: tail.syntheticUserMessage,
      synthetic_assistant_message: tail.syntheticAssistantMessage,
      records_written: tail.recordsWritten,
      // Normal run never anchors the active context on prior-agent failure.
      active_context_mentions_prior_agent_failure: false,
    },
    verified_facts: proposal.verifiedFacts.map((f) => ({
      claim: redactSecrets(f.text),
      evidence: redactSecrets(f.evidence ?? ""),
      confidence: "medium" as Confidence,
    })),
    failed_paths_to_avoid: proposal.failedHypotheses.map((h) => ({
      path: redactSecrets(h.text),
      why_bad: redactSecrets(h.evidence ?? "ruled out during the removed suffix"),
      evidence: redactSecrets(h.evidence ?? ""),
      repo_cleanup_needed: reconciliation.working_tree_contains_failed_path_changes,
    })),
    corrected_conclusions: proposal.refutedHypotheses.map((r) => ({
      wrong_conclusion: redactSecrets(r.text),
      corrected_conclusion: redactSecrets(r.evidence ?? ""),
      evidence: redactSecrets(r.evidence ?? ""),
    })),
    open_questions: proposal.openQuestions.map(redactSecrets),
    relevant_files: proposal.relevantFiles.map(redactSecrets),
    commands_and_tests: proposal.testResults.map((t) => ({
      command: redactSecrets(t.command),
      result: t.result,
      notes: "",
    })),
    repo_state: {
      branch: repo.branch,
      git_status: repo.git_status,
      changed_files: repo.changed_files,
      recent_commits: repo.recent_commits,
    },
    schema_fingerprint: ctx.fingerprint,
    disk_reconciliation: {
      working_tree_contains_failed_path_changes:
        reconciliation.working_tree_contains_failed_path_changes,
      action_taken: "none",
      described_in_replacement_tail: true,
    },
    distillation: {
      prefix_distilled: false,
      tail_replaced: true,
      happy_path_rewrite: false,
    },
  };
}

export async function writeManifest(
  m: WashManifest,
  outDir: string,
  deps: { clock: Clock; logger: Logger },
): Promise<{ jsonPath: string; mdPath: string }> {
  const ts = washTimestamp(deps.clock);
  const stamped: WashManifest = { ...m, created_at: deps.clock.now().toISOString() };

  const jsonPath = join(outDir, `${ts}-wash.json`);
  const mdPath = join(outDir, `${ts}-wash.md`);

  await mkdir(outDir, { recursive: true });
  await writeFile(jsonPath, JSON.stringify(stamped, null, 2) + "\n", "utf8");
  await writeFile(mdPath, renderMarkdown(stamped), "utf8");

  deps.logger.info(`manifest: wrote ${jsonPath} and ${mdPath}`);
  return { jsonPath, mdPath };
}
