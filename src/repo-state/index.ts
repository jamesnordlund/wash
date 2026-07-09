import { execFile } from "node:child_process";
import type { Logger } from "../core/index.js";

export interface RepoState {
  branch: string | null;
  git_status: string | null;
  changed_files: string[];
  recent_commits: string[];
  isRepo: boolean;
}

const GIT_TIMEOUT_MS = 3000;

function runGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout.toString());
      },
    );
  });
}

function nonEmptyLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

/**
 * Parse `git status --porcelain` into a changed-file list. Covers modified,
 * staged, and untracked (`??`) entries — the "rip out and rewrite from scratch"
 * case that `git diff --name-only` (tracked, unstaged only) never names. The
 * porcelain line is `XY <path>`; a rename is `XY <old> -> <new>` (we report the
 * new path). Never emits a full diff.
 */
function parsePorcelainPaths(text: string): string[] {
  const files: string[] = [];
  for (const line of text.split("\n")) {
    if (line.length <= 3) continue;
    let path = line.slice(3).trim();
    const arrow = path.indexOf(" -> ");
    if (arrow !== -1) {
      path = path.slice(arrow + 4);
    }
    if (path.length > 0) files.push(path);
  }
  return files;
}

const EMPTY_STATE: RepoState = {
  branch: null,
  git_status: null,
  changed_files: [],
  recent_commits: [],
  isRepo: false,
};

export async function collectRepoState(
  cwd: string,
  deps: { logger: Logger },
): Promise<RepoState> {
  try {
    await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    deps.logger.info("repo-state: not a git repository; degrading to empty state");
    return { ...EMPTY_STATE, changed_files: [], recent_commits: [] };
  }

  const branch = await runGit(cwd, ["branch", "--show-current"])
    .then((out) => out.trim() || null)
    .catch(() => null);

  const status = await runGit(cwd, ["status", "--short"])
    .then((out) => (out.trim().length > 0 ? out.trimEnd() : ""))
    .catch(() => null);

  // Porcelain status names modified + staged + untracked files (a summary of
  // paths, never a full diff) so the failed-path reconciliation
  // can report files left on disk, including untracked ones.
  const changedFiles = await runGit(cwd, ["status", "--porcelain"])
    .then((out) => parsePorcelainPaths(out))
    .catch(() => []);

  const recentCommits = await runGit(cwd, ["log", "--oneline", "-n", "5"])
    .then((out) => nonEmptyLines(out))
    .catch(() => []);

  return {
    branch,
    git_status: status,
    changed_files: changedFiles,
    recent_commits: recentCommits,
    isRepo: true,
  };
}
