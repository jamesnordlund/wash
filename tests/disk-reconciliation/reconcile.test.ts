import { describe, it, expect } from "vitest";
import { reconcile } from "../../src/disk-reconciliation/index.js";
import type { RepoState } from "../../src/repo-state/index.js";

function repo(overrides: Partial<RepoState> = {}): RepoState {
  return {
    branch: "main",
    git_status: null,
    changed_files: [],
    recent_commits: [],
    isRepo: true,
    ...overrides,
  };
}

describe("reconcile — single reconciliation clause", () => {
  it("names failed-path files in the partial-changes clause", () => {
    const state = repo({ changed_files: ["src/foo.ts", "src/bar.ts", "README.md"] });
    const clause = reconcile(state, ["src/foo.ts", "src/bar.ts"]);
    expect(clause.working_tree_contains_failed_path_changes).toBe("yes");
    expect(clause.files).toEqual(["src/foo.ts", "src/bar.ts"]);
    expect(clause.clauseText).toContain("src/foo.ts");
    expect(clause.clauseText).toContain("src/bar.ts");
    expect(clause.clauseText).toContain("Revert or reconcile");
    expect(clause.offeredStash).toBe(true);
  });

  it("emits the already-reverted clause when no failed-path changes remain", () => {
    const state = repo({ changed_files: ["README.md"] });
    const clause = reconcile(state, ["src/foo.ts"]);
    expect(clause.working_tree_contains_failed_path_changes).toBe("no");
    expect(clause.files).toEqual([]);
    expect(clause.clauseText).toContain("already been reverted");
    expect(clause.offeredStash).toBe(false);
  });

  it("returns unknown when the working tree is not a git repo", () => {
    const state = repo({ isRepo: false, branch: null });
    const clause = reconcile(state, ["src/foo.ts"]);
    expect(clause.working_tree_contains_failed_path_changes).toBe("unknown");
    expect(clause.files).toEqual([]);
    expect(clause.offeredStash).toBe(false);
  });

  it("returns exactly one clause and never mutates git (pure function)", () => {
    const state = repo({ changed_files: ["src/foo.ts"] });
    const before = JSON.stringify(state);
    const clause = reconcile(state, ["src/foo.ts"]);
    expect(JSON.stringify(state)).toBe(before);
    expect(typeof clause.clauseText).toBe("string");
    expect(clause.clauseText.length).toBeGreaterThan(0);
  });
});
