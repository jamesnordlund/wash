import { describe, it, expect } from "vitest";
import { reconcile } from "../../src/disk-reconciliation/index.js";
import type { RepoState } from "../../src/repo-state/index.js";

function repo(overrides: Partial<RepoState> = {}): RepoState {
  return {
    branch: "main",
    git_status: "",
    changed_files: [],
    recent_commits: [],
    isRepo: true,
    ...overrides,
  };
}

describe("reconcile — advisory workspace observations", () => {
  it("reports exact path overlap separately from all observed paths without attributing changes", () => {
    const path = 'src/"foo"\n\u001b.ts';
    const changed = [path, "README.md"];
    const state = repo({ git_status: "summary", changed_files: changed });
    const before = JSON.stringify(state);
    const clause = reconcile(state, [path, "readme.md"]);
    expect(clause).toMatchObject({
      workspaceStatus: "changed",
      changedPaths: changed,
      files: [path],
      working_tree_contains_failed_path_changes: "unknown",
      offeredStash: false,
    });
    expect(clause.clauseText).toContain("overlaps");
    expect(clause.clauseText).not.toMatch(/revert|reconcile|stash|ruled-out|\u001b|\n/i);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("reports observed changes even with no overlap", () => {
    const clause = reconcile(repo({ git_status: "summary", changed_files: ["README.md"] }), [
      "src/foo.ts",
    ]);
    expect(clause.workspaceStatus).toBe("changed");
    expect(clause.files).toEqual([]);
    expect(clause.changedPaths).toEqual(["README.md"]);
    expect(clause.clauseText).not.toMatch(/clean|revert/i);
  });

  it("reports no changes under the query for a successful empty snapshot", () => {
    const clause = reconcile(repo(), ["src/foo.ts"]);
    expect(clause.workspaceStatus).toBe("no-changes-observed");
    expect(clause.clauseText).toMatch(/no tracked or untracked changes were observed/i);
    expect(clause.working_tree_contains_failed_path_changes).toBe("unknown");
  });

  it.each([{ isRepo: false }, { git_status: null, changed_files: ["src/foo.ts"] }])(
    "reports unknown for unavailable status (%o)",
    (overrides) => {
      const clause = reconcile(repo(overrides), ["src/foo.ts"]);
      expect(clause.workspaceStatus).toBe("unknown");
      expect(clause.changedPaths).toEqual([]);
      expect(clause.files).toEqual([]);
      expect(clause.offeredStash).toBe(false);
      expect(clause.clauseText).not.toMatch(/clean|revert|stash/i);
    },
  );
});
