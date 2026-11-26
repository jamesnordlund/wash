import type { RepoState } from "../repo-state/index.js";

export interface ReconciliationClause {
  /** @deprecated Status cannot establish which approach caused a change. */
  working_tree_contains_failed_path_changes: "yes" | "no" | "unknown";
  /** Exact overlap with supplied paths, not evidence of causality. Escape for display. */
  files: string[];
  clauseText: string;
  /** @deprecated Workspace observations never offer a stash. */
  offeredStash: boolean;
}

export interface WorkspaceObservation extends ReconciliationClause {
  workspaceStatus: "changed" | "no-changes-observed" | "unknown";
  /** All paths from the snapshot, including paths absent from the supplied list. Escape for display. */
  changedPaths: string[];
}

/** Summarize a snapshot without performing Git actions or inferring how paths changed. */
export function reconcile(repo: RepoState, relevantPaths: string[]): WorkspaceObservation {
  const available = repo.isRepo && repo.git_status !== null;
  const changedPaths = available ? [...repo.changed_files] : [];
  const relevant = new Set(relevantPaths);
  const files = changedPaths.filter((path) => relevant.has(path));
  const workspaceStatus = !available
    ? "unknown"
    : changedPaths.length > 0
      ? "changed"
      : "no-changes-observed";

  // Text is deliberately path-free. Hosts can display escaped paths beside review.
  const clauseText = {
    unknown: "Git workspace status is unknown.",
    "no-changes-observed":
      "No tracked or untracked changes were observed by this Git query (excluding submodule worktree contents).",
    changed:
      "Git observed changed paths." +
      (files.length ? " The snapshot overlaps the supplied path list." : ""),
  }[workspaceStatus];
  return {
    workspaceStatus,
    changedPaths,
    working_tree_contains_failed_path_changes: "unknown",
    files,
    clauseText,
    offeredStash: false,
  };
}
