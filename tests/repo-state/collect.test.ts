import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectRepoState } from "../../src/repo-state/index.js";
import { reconcile } from "../../src/disk-reconciliation/index.js";
import { silentLogger } from "../fixtures/load.js";

const deps = { logger: silentLogger };
let gitTemplate: string;

beforeAll(() => {
  gitTemplate = mkdtempSync(join(tmpdir(), "wash-git-isolation-"));
  mkdirSync(join(gitTemplate, "template"), { mode: 0o700 });
  writeFileSync(join(gitTemplate, "global.gitconfig"), "", { mode: 0o600 });
  expect(statSync(join(gitTemplate, "global.gitconfig")).isFile()).toBe(true);
  expect(readFileSync(join(gitTemplate, "global.gitconfig"), "utf8")).toBe("");
  for (const key of Object.keys(process.env)) {
    if (/^GIT_/i.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(gitTemplate, "global.gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_TEMPLATE_DIR", join(gitTemplate, "template")); // No inherited template hooks.
  vi.stubEnv("GIT_CEILING_DIRECTORIES", realpathSync(tmpdir()));
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(gitTemplate, { recursive: true, force: true });
});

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

  it("reports unknown for a bare repository", async () => {
    const bare = join(nonGitDir, "bare.git");
    execFileSync("git", ["init", "--bare", "-q", bare]);
    expect(reconcile(await collectRepoState(bare, deps), []).workspaceStatus).toBe("unknown");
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
    const git = (args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "ignore" });
    git(["init", "-q", "-b", "observed"]);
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
    expect(state.branch).toBe("observed");
    expect(state.git_status).toBe("Changed paths observed.");
    expect([...state.changed_files].sort()).toEqual(["a.txt", "new-rewrite.ts"]);
    expect(state.recent_commits.length).toBeGreaterThanOrEqual(1);
    expect(state.recent_commits.join("\n")).toContain("initial commit");
  });

  it("reports an untracked failed-path file in changed_files", async () => {
    const state = await collectRepoState(repoDir, deps);
    // git diff --name-only would miss this; git status --porcelain must catch it.
    expect(state.changed_files).toContain("new-rewrite.ts");
  });

  it("ignores stale repository and index selectors inherited from another checkout", async () => {
    const decoyRoot = mkdtempSync(join(tmpdir(), "wash-decoy-"));
    const decoy = join(decoyRoot, "checkout");
    const nested = join(repoDir, "nested");
    mkdirSync(nested);
    const selectors = {
      GIT_DIR: join(decoy, ".git"),
      GIT_WORK_TREE: decoy,
      GIT_COMMON_DIR: join(decoy, ".git"),
      GIT_INDEX_FILE: join(decoy, ".git", "index"),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.worktree",
      GIT_CONFIG_VALUE_0: decoy,
    };
    try {
      execFileSync("git", ["init", "-q", "-b", "decoy", decoy]);
      writeFileSync(join(decoy, "decoy.txt"), "decoy\n");
      execFileSync("git", ["-C", decoy, "add", "decoy.txt"]);
      for (const [key, value] of Object.entries(selectors)) vi.stubEnv(key, value);
      const state = await collectRepoState(nested, deps);
      expect(state).toMatchObject({ isRepo: true, branch: "observed" });
      expect([...state.changed_files].sort()).toEqual(["a.txt", "new-rewrite.ts"]);
      expect((await collectRepoState(decoyRoot, deps)).isRepo).toBe(false);
    } finally {
      for (const key of Object.keys(selectors)) vi.stubEnv(key, undefined);
      rmSync(nested, { recursive: true, force: true });
      rmSync(decoyRoot, { recursive: true, force: true });
    }
  });

  it("refuses a split index without refreshing its shared index metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wash-split-index-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
      git("init", "-q");
      writeFileSync(join(dir, "tracked.txt"), "tracked\n");
      git("add", "tracked.txt");
      git("update-index", "--split-index");
      const gitDir = join(dir, ".git");
      const shared = readdirSync(gitDir)
        .filter((name) => name.startsWith("sharedindex."))
        .map((name) => join(gitDir, name));
      expect(shared.length).toBeGreaterThan(0);
      for (const path of shared) utimesSync(path, 946684800, 946684800);
      const snapshot = () =>
        [join(gitDir, "index"), ...shared].map((path) => [
          readFileSync(path),
          statSync(path).mtimeMs,
        ]);
      const before = snapshot();
      expect(reconcile(await collectRepoState(dir, deps), []).workspaceStatus).toBe("unknown");
      expect(snapshot()).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("distinguishes a clean snapshot from a Git failure in a worktree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wash-status-"));
    try {
      execFileSync("git", ["init", "-q", dir]);
      const clean = await collectRepoState(dir, deps);
      expect(reconcile(clean, []).workspaceStatus).toBe("no-changes-observed");
      expect(clean.branch).not.toBeNull();
      expect(clean.git_status).toBe("");
      expect(clean.recent_commits).toEqual([]);

      writeFileSync(join(dir, ".git", "index"), "corrupt-index");
      const failed = await collectRepoState(dir, deps);
      expect(reconcile(failed, []).workspaceStatus).toBe("unknown");
      expect(failed.git_status).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "reports both rename paths and exact names without changing the worktree or Git metadata",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "wash-rename-"));
      try {
        const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
        const from = 'old "quoted" 雪.txt';
        const to = ' new -> "quoted" 雪.txt ';
        const untracked = '"quoted-looking"\tline\nbreak\\name.ts';
        git("init", "-q");
        writeFileSync(join(dir, from), "rename me\n");
        writeFileSync(join(dir, "unrelated.txt"), "base\n");
        writeFileSync(join(dir, "unchanged.txt"), "same\n");
        git("add", "--", from, "unrelated.txt", "unchanged.txt");
        git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
        git("mv", "--", from, to);
        // A normal status may refresh the cached stat data for this unchanged file.
        const unchanged = join(dir, "unchanged.txt");
        rmSync(unchanged);
        writeFileSync(unchanged, "same\n");
        writeFileSync(join(dir, "unrelated.txt"), "changed\n");
        writeFileSync(join(dir, untracked), "new\n");
        git("config", "status.renames", "false");
        git("config", "status.showUntrackedFiles", "no");
        const hook = join(dir, ".git", "monitor.sh");
        writeFileSync(hook, "#!/bin/sh\nprintf ran > monitor-ran\n", { mode: 0o700 });
        git("config", "core.fsmonitor", hook);
        const snapshot = () =>
          readdirSync(dir, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => join(entry.parentPath, entry.name))
            .sort()
            .map((path) => [path, readFileSync(path), statSync(path).mtimeMs]);
        const before = snapshot();
        const state = await collectRepoState(dir, deps);
        expect(snapshot()).toEqual(before);
        expect(new Set(state.changed_files)).toEqual(
          new Set([from, to, untracked, "unrelated.txt"]),
        );
        const notice = reconcile(state, [from, to]);
        expect(notice.workspaceStatus).toBe("changed");
        expect(new Set(notice.files)).toEqual(new Set([from, to]));
        expect(notice.changedPaths).toContain("unrelated.txt");
        expect(notice.files).not.toContain("unrelated.txt");
        expect(state.git_status).not.toContain(untracked);

        git("config", "filter.local.clean", "printf ran > filter-ran; /bin/cat");
        writeFileSync(join(dir, ".gitattributes"), "unchanged.txt filter=local\n");
        const beforeFilter = snapshot();
        expect(reconcile(await collectRepoState(dir, deps), []).workspaceStatus).toBe("unknown");
        expect(snapshot()).toEqual(beforeFilter);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("includes unmerged paths and reports a detached branch as null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wash-conflict-"));
    try {
      const git = (args: string[], input?: string) =>
        execFileSync("git", args, { cwd: dir, input, encoding: "utf8" });
      git(["init", "-q"]);
      git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "base",
        "--allow-empty",
      ]);
      git(["checkout", "-q", "--detach"]);
      const path = "merge conflict.txt";
      writeFileSync(join(dir, path), "worktree\n");
      const hash = git(["hash-object", "-w", "--stdin"], "staged\n").trim();
      git(
        ["update-index", "--index-info"],
        [1, 2, 3].map((stage) => `100644 ${hash} ${stage}\t${path}\n`).join(""),
      );
      const state = await collectRepoState(dir, deps);
      expect(state.isRepo).toBe(true);
      expect(state.branch).toBeNull();
      expect(state.changed_files).toEqual([path]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32").each([
    ["timeout", "exec /bin/sleep 60"],
    [
      "missing rename source",
      String.raw`printf '# branch.oid (initial)\000# branch.head main\0002 R. N... 100644 100644 100644 0000000000000000000000000000000000000000 0000000000000000000000000000000000000000 R100 new\000'`,
    ],
    [
      "unknown record after a valid change",
      String.raw`printf '# branch.oid (initial)\000# branch.head main\000? valid\000x unexpected\000'`,
    ],
    [
      "incomplete output",
      String.raw`printf '# branch.oid (initial)\000# branch.head main\000? unterminated'`,
    ],
    [
      "invalid path encoding",
      String.raw`printf '# branch.oid (initial)\000# branch.head main\000? \377\000'`,
    ],
  ])(
    "reports unknown for %s rather than partial or empty results",
    async (_case, command) => {
      const dir = mkdtempSync(join(tmpdir(), "wash-git-shim-"));
      const path = process.env.PATH;
      try {
        writeFileSync(
          join(dir, "git"),
          `#!/bin/sh\ncase "$2" in\nconfig) exit 0;;\nrev-parse) pwd; exit 0;;\nesac\n${command}\n`,
          { mode: 0o700 },
        );
        vi.stubEnv("PATH", dir);
        const state = await collectRepoState(dir, deps);
        expect(state.git_status).toBeNull();
        expect(state.changed_files).toEqual([]);
        expect(reconcile(state, []).workspaceStatus).toBe("unknown");
      } finally {
        vi.stubEnv("PATH", path);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    10_000,
  );

  it("never surfaces a full diff string for a real repo", async () => {
    const state = await collectRepoState(repoDir, deps);
    const blob = JSON.stringify(state);
    expect(blob).not.toContain("diff --git");
    expect(blob).not.toContain("@@ -");
  });
});
