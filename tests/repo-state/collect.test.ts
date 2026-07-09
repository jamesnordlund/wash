import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectRepoState } from "../../src/repo-state/index.js";
import { silentLogger } from "../fixtures/load.js";

const deps = { logger: silentLogger };

describe("collectRepoState — non-git dir degrades", () => {
  let nonGitDir: string;

  beforeAll(() => {
    nonGitDir = mkdtempSync(join(tmpdir(), "wash-nongit-"));
  });

  afterAll(() => {
    rmSync(nonGitDir, { recursive: true, force: true });
  });

  it("returns isRepo=false with empty fields and does not throw", async () => {
    const state = await collectRepoState(nonGitDir, deps);
    expect(state.isRepo).toBe(false);
    expect(state.branch).toBeNull();
    expect(state.git_status).toBeNull();
    expect(state.changed_files).toEqual([]);
    expect(state.recent_commits).toEqual([]);
  });

  it("never surfaces a full diff string", async () => {
    const state = await collectRepoState(nonGitDir, deps);
    const blob = JSON.stringify(state);
    expect(blob).not.toContain("diff --git");
    expect(blob).not.toContain("@@");
  });
});

describe("collectRepoState — real temp git repo", () => {
  let repoDir: string;

  beforeAll(() => {
    repoDir = mkdtempSync(join(tmpdir(), "wash-git-"));
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repoDir, stdio: "ignore" });
    git(["init", "-q"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    writeFileSync(join(repoDir, "a.txt"), "hello\n");
    git(["add", "a.txt"]);
    git(["commit", "-q", "-m", "initial commit"]);
    // create an uncommitted change so changed_files is non-empty
    writeFileSync(join(repoDir, "a.txt"), "hello world\n");
    // an untracked file left by a failed "rip out and rewrite" path
    writeFileSync(join(repoDir, "new-rewrite.ts"), "export const rewrite = true;\n");
  });

  afterAll(() => {
    rmSync(repoDir, { recursive: true, force: true });
  });

  it("collects branch, status, changed files, and recent commits", async () => {
    const state = await collectRepoState(repoDir, deps);
    expect(state.isRepo).toBe(true);
    expect(state.branch).not.toBeNull();
    expect(state.changed_files).toContain("a.txt");
    expect(state.recent_commits.length).toBeGreaterThanOrEqual(1);
    expect(state.recent_commits.join("\n")).toContain("initial commit");
  });

  it("reports an untracked failed-path file in changed_files", async () => {
    const state = await collectRepoState(repoDir, deps);
    // git diff --name-only would miss this; git status --porcelain must catch it.
    expect(state.changed_files).toContain("new-rewrite.ts");
  });

  it("never surfaces a full diff string for a real repo", async () => {
    const state = await collectRepoState(repoDir, deps);
    const blob = JSON.stringify(state);
    expect(blob).not.toContain("diff --git");
    expect(blob).not.toContain("@@ -");
  });
});
