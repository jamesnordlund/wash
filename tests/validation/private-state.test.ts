import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
  readFile,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi, type TestContext } from "vitest";
import { digestPrivateFile, resolvePrivateDirectory } from "../../src/private-state/index.js";

const roots: string[] = [];
async function root() {
  const path = await mkdtemp(join(await realpath(tmpdir()), "wash-private-"));
  roots.push(path);
  return path;
}
async function privateRoot(skip: TestContext["skip"]) {
  if (!["darwin", "linux"].includes(process.platform) || process.getuid?.() !== process.geteuid?.())
    skip("requires verifiable POSIX ownership");
  if (process.umask() & 0o700) skip("umask masks owner permissions required by private storage");
  const path = await root();
  // Check a clean fixture before introducing faults. A supported platform alone
  // is not enough (e.g. Linux overlay mounts or macOS tmp paths with inherited ACLs).
  await resolvePrivateDirectory(path).catch((error: unknown) => {
    if (
      error instanceof Error &&
      /^Wash private storage: (filesystem privacy could not be verified|ACL-free access could not be verified|unsafe directory or ancestor)$/.test(
        error.message,
      )
    )
      skip(error.message);
    throw error;
  });
  return path;
}
function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  return execFileSync("git", ["--no-optional-locks", ...args], {
    cwd,
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    stdio: "pipe",
  });
}
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it("uses an existing private session directory and only creates missing state on request", async ({
  skip,
}) => {
  const base = await privateRoot(skip);
  const state = join(base, "state", "audit");
  await expect(resolvePrivateDirectory(state)).rejects.toThrow(/missing/i);
  expect(await readdir(base)).toEqual([]);
  expect(await resolvePrivateDirectory(state, { create: true })).toBe(state);
  expect((await stat(state)).mode & 0o777).toBe(0o700);
  expect((await stat(join(base, "state"))).mode & 0o777).toBe(0o700);
});

it("rejects unsafe modes, non-directories, and both leaf and ancestor symlinks", async ({
  skip,
}) => {
  const base = await privateRoot(skip);
  const unsafe = join(base, "unsafe");
  await mkdir(unsafe, { mode: 0o700 });
  await chmod(unsafe, 0o755);
  await expect(resolvePrivateDirectory(unsafe)).rejects.toThrow(/destination must be .* \(0700\)/i);
  await chmod(unsafe, 0o777);
  await expect(resolvePrivateDirectory(join(unsafe, "new"), { create: true })).rejects.toThrow(
    /unsafe/i,
  );
  expect(await readdir(unsafe)).toEqual([]);
  const file = join(base, "file");
  await writeFile(file, "synthetic", { mode: 0o600 });
  const good = join(base, "good");
  await mkdir(good, { mode: 0o700 });
  const alias = join(base, "alias");
  await symlink(good, alias, "dir");
  for (const target of [file, alias, join(alias, "missing")]) {
    await expect(resolvePrivateDirectory(target, { create: true })).rejects.toThrow(/unsafe/i);
  }
  expect(await readdir(good)).toEqual([]);
});

it("rejects real Git worktrees and linked worktrees, independent of ignore rules and Git environment", async ({
  skip,
}) => {
  const base = await privateRoot(skip);
  const repo = join(base, "repo");
  const linked = join(base, "linked");
  const outside = join(base, "repo-sibling");
  await mkdir(repo, { mode: 0o700 });
  await mkdir(outside, { mode: 0o700 });
  git(repo, "init", "-q");
  const ignore = Buffer.from("*\n!sessions/\n!sessions/**\n");
  const legacy = Buffer.from("synthetic tracked legacy artifact\n");
  await writeFile(join(repo, ".gitignore"), ignore);
  await writeFile(join(repo, "legacy"), legacy);
  git(repo, "add", "-f", ".gitignore", "legacy");
  git(
    repo,
    "-c",
    "user.name=Synthetic",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  git(repo, "worktree", "add", "--detach", linked);
  const status = git(repo, "status", "--porcelain");
  const index = await readFile(join(repo, ".git", "index"));
  const nested = join(repo, "nested");
  await mkdir(nested, { mode: 0o700 });
  git(nested, "init", "-q");
  vi.stubEnv("GIT_DIR", join(base, "nonexistent"));
  vi.stubEnv("GIT_CEILING_DIRECTORIES", repo);
  const alias = join(base, "alias");
  await symlink(repo, alias, "dir");
  for (const dir of [repo, linked, nested]) {
    const sessions = join(dir, "sessions");
    await mkdir(sessions, { mode: 0o700 });
    await expect(resolvePrivateDirectory(sessions)).rejects.toThrow(/worktree/i);
    await expect(resolvePrivateDirectory(join(dir, "missing"), { create: true })).rejects.toThrow(
      /worktree/i,
    );
    expect(await readdir(sessions)).toEqual([]);
  }
  await expect(resolvePrivateDirectory(join(alias, "sessions"))).rejects.toThrow(/unsafe/i);
  expect(await resolvePrivateDirectory(outside, { readOnly: true })).toBe(outside);
  expect(git(repo, "status", "--porcelain")).toEqual(status);
  expect(await readFile(join(repo, ".git", "index"))).toEqual(index);
  expect(await readFile(join(repo, ".gitignore"))).toEqual(ignore);
  expect(await readFile(join(repo, "legacy"))).toEqual(legacy);
});

it("fails closed when Git detection is unavailable", async ({ skip }) => {
  const base = await privateRoot(skip);
  vi.stubEnv("PATH", base);
  await expect(resolvePrivateDirectory(join(base, "new"), { create: true })).rejects.toThrow(
    /Git/i,
  );
  expect(await readdir(base)).toEqual([]);
});

it("fails closed when Windows ACL privacy is not supported", async () => {
  const base = await root();
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    const unsupported = /user-only access cannot be verified on this platform/i;
    await expect(resolvePrivateDirectory(join(base, "new"), { create: true })).rejects.toThrow(
      unsupported,
    );
    await expect(digestPrivateFile(base, join(base, "missing.jsonl"))).rejects.toThrow(unsupported);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  expect(await readdir(base)).toEqual([]);
});

it.skipIf(process.platform !== "darwin")(
  "refuses an ACL-bearing directory even at mode 0700",
  async ({ skip }) => {
    const base = await privateRoot(skip);
    execFileSync("/bin/chmod", ["+a", "everyone allow list,search", base]);
    try {
      await expect(resolvePrivateDirectory(base)).rejects.toThrow(/ACL/i);
    } finally {
      execFileSync("/bin/chmod", ["-N", base]);
    }
  },
);
