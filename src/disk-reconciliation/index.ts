import type { RepoState } from "../repo-state/index.js";
import { redactSecrets } from "../core/index.js";

export interface ReconciliationClause {
  working_tree_contains_failed_path_changes: "yes" | "no" | "unknown";
  files: string[];
  clauseText: string;
  offeredStash: boolean;
}

function classifyFailedPathFiles(
  repo: RepoState,
  failedPathFiles: string[],
): string[] {
  const failed = new Set(failedPathFiles);
  return repo.changed_files.filter((file) => failed.has(file));
}

/**
 * Returns exactly one reconciliation clause. Never executes git.
 */
export function reconcile(
  repo: RepoState,
  failedPathFiles: string[],
): ReconciliationClause {
  if (!repo.isRepo) {
    return {
      working_tree_contains_failed_path_changes: "unknown",
      files: [],
      clauseText:
        "The repository state could not be determined, so I cannot confirm whether the ruled-out approach left changes in the working tree; verify and reconcile manually before proceeding.",
      offeredStash: false,
    };
  }

  const files = classifyFailedPathFiles(repo, failedPathFiles);

  if (files.length > 0) {
    return {
      working_tree_contains_failed_path_changes: "yes",
      files,
      clauseText: `The working tree currently contains partial changes from the ruled-out approach in ${redactSecrets(files.join(", "))}. Revert or reconcile them before proceeding.`,
      offeredStash: true,
    };
  }

  return {
    working_tree_contains_failed_path_changes: "no",
    files: [],
    clauseText:
      "The changes from the ruled-out approach have already been reverted; the working tree is clean with respect to it.",
    offeredStash: false,
  };
}
