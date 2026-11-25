import { mkdir, writeFile, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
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
import { CLAUDE_SESSION_ADAPTER, isTestedClaudeVersion } from "../clone-writer/adapter.js";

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
  integrity?: {
    sourceSnapshotSha256: string;
    cloneSha256: string;
  };
}

export interface WashManifest {
  version: "0.3";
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
    selected_boundary_id: string;
    confidence: Confidence;
    force_review: boolean;
    confidence_reasons: string[];
    preserve_through: { message_index: number; summary: string };
    remove_from: { message_index: number; summary: string };
    evidence: string[];
    risks: string[];
    alternatives: {
      boundary_id: string;
      description: string;
      tradeoff: string;
      preserve_through_index: number;
    }[];
    impact: BoundaryDecision["impact"];
  };
  replacement_tail: {
    synthetic_user_message: string;
    synthetic_assistant_message: string | null;
    records_written: number;
    active_context_mentions_prior_agent_failure: boolean;
    claim_ids: string[];
  };
  evidence_backed_claims: {
    id: string;
    kind: ReplacementTail["claims"][number]["kind"];
    text: string;
    origin: "transcript" | "user-hint" | "reviewer";
    evidence: { record_index: number; source_record_sha256: string }[];
  }[];
  verified_facts: {
    claim: string;
    evidence: string;
    confidence: Confidence;
    record_index: number;
  }[];
  failed_paths_to_avoid: {
    path: string;
    why_bad: string;
    evidence: string;
    record_index: number;
    repo_cleanup_needed: "yes" | "no" | "unknown";
  }[];
  corrected_conclusions: {
    wrong_conclusion: string;
    corrected_conclusion: string;
    evidence: string;
    record_index: number;
  }[];
  open_questions: string[];
  relevant_files: string[];
  commands_and_tests: {
    command: string;
    result: "pass" | "fail" | "unknown";
    notes: string;
    record_index: number;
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
  analyzer_sampling: AnalyzerProposal["sampling"] | null;
  session_adapter: {
    name: "claude-jsonl";
    compatibility_policy: "structural-fingerprint";
    detected_claude_version: string | null;
    tested_version: boolean;
  };
  artifact_integrity: {
    algorithm: "sha256";
    source_snapshot_sha256: string | null;
    clone_sha256: string | null;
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
    version: "0.3",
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
      selected_boundary_id: decision.selected_boundary_id,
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
      impact: decision.impact,
    },
    replacement_tail: {
      synthetic_user_message: tail.syntheticUserMessage,
      synthetic_assistant_message: tail.syntheticAssistantMessage,
      records_written: tail.recordsWritten,
      // Normal run never anchors the active context on prior-agent failure.
      active_context_mentions_prior_agent_failure: false,
      claim_ids: tail.claims.map((claim) => claim.id),
    },
    evidence_backed_claims: tail.claims.map((claim) => ({
      id: claim.id,
      kind: claim.kind,
      text: claim.text,
      origin: claim.origin,
      evidence: claim.evidence.map((evidence) => ({
        record_index: evidence.recordIndex,
        source_record_sha256: evidence.sourceRecordSha256,
      })),
    })),
    verified_facts: proposal.verifiedFacts.map((f) => ({
      claim: redactSecrets(f.text),
      evidence: redactSecrets(f.evidence ?? ""),
      confidence: "medium" as Confidence,
      record_index: f.recordIndex,
    })),
    failed_paths_to_avoid: proposal.failedHypotheses.map((h) => ({
      path: redactSecrets(h.text),
      why_bad: redactSecrets(h.evidence ?? "ruled out during the removed suffix"),
      evidence: redactSecrets(h.evidence ?? ""),
      record_index: h.recordIndex,
      repo_cleanup_needed: reconciliation.working_tree_contains_failed_path_changes,
    })),
    corrected_conclusions: proposal.refutedHypotheses.map((r) => ({
      wrong_conclusion: redactSecrets(r.text),
      corrected_conclusion: redactSecrets(r.evidence ?? ""),
      evidence: redactSecrets(r.evidence ?? ""),
      record_index: r.recordIndex,
    })),
    open_questions: proposal.openQuestions.map(redactSecrets),
    relevant_files: proposal.relevantFiles.map(redactSecrets),
    commands_and_tests: proposal.testResults.map((t) => ({
      command: redactSecrets(t.command),
      result: t.result,
      notes: "",
      record_index: t.recordIndex,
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
    analyzer_sampling: proposal.sampling ?? null,
    session_adapter: {
      name: "claude-jsonl",
      compatibility_policy: CLAUDE_SESSION_ADAPTER.compatibilityPolicy,
      detected_claude_version: ctx.fingerprint.cli_version,
      tested_version: isTestedClaudeVersion(ctx.fingerprint.cli_version),
    },
    artifact_integrity: {
      algorithm: "sha256",
      source_snapshot_sha256: ctx.integrity?.sourceSnapshotSha256 ?? null,
      clone_sha256: ctx.integrity?.cloneSha256 ?? null,
    },
  };
}

export interface StagedManifestPaths {
  jsonPath: string;
  mdPath: string;
  stagedJsonPath: string;
  stagedMdPath: string;
  readyPath: string;
  stagedReadyPath: string;
  stagingDir: string;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function stageManifest(
  m: WashManifest,
  outDir: string,
  deps: { clock: Clock; logger: Logger },
): Promise<StagedManifestPaths> {
  const ts = washTimestamp(deps.clock);
  const stamped: WashManifest = { ...m, created_at: deps.clock.now().toISOString() };
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  const stagingDir = await mkdtemp(join(outDir, ".wash-manifest-stage-"));
  const jsonPath = join(outDir, `${ts}-wash.json`);
  const mdPath = join(outDir, `${ts}-wash.md`);
  const stagedJsonPath = join(stagingDir, `${ts}-wash.json`);
  const stagedMdPath = join(stagingDir, `${ts}-wash.md`);
  const readyPath = join(outDir, `${ts}-wash.ready`);
  const stagedReadyPath = join(stagingDir, `${ts}-wash.ready`);
  try {
    const jsonBody = JSON.stringify(stamped, null, 2) + "\n";
    const markdownBody = renderMarkdown(stamped);
    await writeFile(stagedJsonPath, jsonBody, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(stagedMdPath, markdownBody, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(
      stagedReadyPath,
      JSON.stringify({
        version: 1,
        manifest: `${ts}-wash.json`,
        manifest_sha256: createHash("sha256").update(jsonBody).digest("hex"),
        markdown_sha256: createHash("sha256").update(markdownBody).digest("hex"),
        clone_session_id: stamped.whitewashed_session.session_id,
        clone_sha256: stamped.artifact_integrity.clone_sha256,
      }) + "\n",
      {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      },
    );
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
  deps.logger.info("manifest: staged private JSON and Markdown candidates");
  return {
    jsonPath,
    mdPath,
    stagedJsonPath,
    stagedMdPath,
    readyPath,
    stagedReadyPath,
    stagingDir,
  };
}

export async function publishManifest(
  staged: StagedManifestPaths,
  deps: { logger: Logger },
): Promise<{ jsonPath: string; mdPath: string; readyPath: string }> {
  if (
    (await pathExists(staged.jsonPath)) ||
    (await pathExists(staged.mdPath)) ||
    (await pathExists(staged.readyPath))
  ) {
    throw new Error("manifest: refusing to replace an existing manifest");
  }
  let jsonPublished = false;
  let mdPublished = false;
  let readyPublished = false;
  try {
    await rename(staged.stagedJsonPath, staged.jsonPath);
    jsonPublished = true;
    await rename(staged.stagedMdPath, staged.mdPath);
    mdPublished = true;
    // This is the transaction commit signal for Wash-owned consumers. It is
    // deliberately renamed only after both human-readable artifacts exist.
    await rename(staged.stagedReadyPath, staged.readyPath);
    readyPublished = true;
    await rm(staged.stagingDir, { recursive: true, force: true });
  } catch (error) {
    if (readyPublished) await rm(staged.readyPath, { force: true });
    if (jsonPublished) await rm(staged.jsonPath, { force: true });
    if (mdPublished) await rm(staged.mdPath, { force: true });
    throw error;
  }
  deps.logger.info(
    `manifest: published JSON/Markdown and atomically committed readiness marker ${staged.readyPath}`,
  );
  return {
    jsonPath: staged.jsonPath,
    mdPath: staged.mdPath,
    readyPath: staged.readyPath,
  };
}

export async function discardManifest(staged: StagedManifestPaths): Promise<void> {
  await rm(staged.stagingDir, { recursive: true, force: true });
}

export async function writeManifest(
  m: WashManifest,
  outDir: string,
  deps: { clock: Clock; logger: Logger },
): Promise<{ jsonPath: string; mdPath: string; readyPath: string }> {
  const staged = await stageManifest(m, outDir, deps);
  return publishManifest(staged, deps);
}
