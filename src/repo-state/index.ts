import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Logger } from "../core/index.js";

export interface RepoState {
  branch: string | null;
  /** null if unavailable, empty if no changes were observed, otherwise a path-free summary. */
  git_status: string | null;
  /** Exact repository-root-relative paths. Escape separately for display. */
  changed_files: string[];
  recent_commits: string[];
  /** True when a valid workspace snapshot confirmed a Git worktree. */
  isRepo: boolean;
}

const GIT_TIMEOUT_MS = 3000;

function gitRunner(cwd: string, macOSAdvisory: boolean): (args: string[]) => Promise<Buffer> {
  // Discover from cwd, not from an inherited repository, alternate index, or
  // command config. Keep config file selection so the filter check sees the
  // same on-disk config as status, and honor a caller's discovery ceiling.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^GIT_/i.test(key) &&
      !/^GIT_(CONFIG_(GLOBAL|SYSTEM|NOSYSTEM)|CEILING_DIRECTORIES)$/i.test(key)
    ) {
      delete env[key];
    }
  }
  Object.assign(env, {
    GIT_NO_LAZY_FETCH: "1",
    // Trace2 can also be enabled by system/global config and write to a file.
    GIT_TRACE2: "0",
    GIT_TRACE2_EVENT: "0",
    GIT_TRACE2_PERF: "0",
  });
  if (macOSAdvisory) env.PATH = "/usr/bin:/bin";
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        macOSAdvisory ? "/usr/bin/git" : "git",
        ["--no-optional-locks", ...args],
        {
          cwd,
          env,
          encoding: "buffer",
          timeout: GIT_TIMEOUT_MS,
          killSignal: "SIGKILL",
          windowsHide: true,
        },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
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

/** Decode one complete porcelain v2 `-z --branch` snapshot, never a partial result. */
function parsePorcelainPaths(output: Buffer): { branch: string | null; paths: string[] } | null {
  // Invalid UTF-8 would collapse distinct POSIX paths if decoded with replacement characters.
  const entries = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(output)
    .split("\0");
  if (entries.pop() !== "") return null;

  const oid = "[0-9a-f]{40}(?:[0-9a-f]{24})?";
  const submodule = "(?:N\\.\\.\\.|S[.C][.M][.U])";
  const modes = "(?:[0-7]{6} )";
  const branchOid = new RegExp(`^# branch\\.oid (?:\\(initial\\)|${oid})$`);
  const ordinary = new RegExp(`^1 [.MADT]{2} ${submodule} ${modes}{3}${oid} ${oid} (.+)$`, "s");
  const renamed = new RegExp(
    `^2 [.MADRCT]{2} ${submodule} ${modes}{3}${oid} ${oid} [RC](?:100|[0-9]{1,2}) (.+)$`,
    "s",
  );
  const unmerged = new RegExp(
    `^u (?:DD|AU|UD|UA|DU|AA|UU) ${submodule} ${modes}{4}${oid} ${oid} ${oid} (.+)$`,
    "s",
  );

  if (!branchOid.test(entries[0] ?? "")) return null;
  const head = /^# branch\.head ([^\x00-\x20\x7f]+)$/.exec(entries[1] ?? "")?.[1];
  if (!head) return null;

  let i = 2;
  // Porcelain v2 permits additional headers. They precede the path records.
  while (entries[i]?.startsWith("# ")) i++;
  const paths = new Set<string>();
  for (; i < entries.length; i++) {
    const record = entries[i];
    if (!record) return null;
    if (record.startsWith("? ") && record.length > 2) {
      paths.add(record.slice(2));
      continue;
    }
    const path = (ordinary.exec(record) ?? renamed.exec(record) ?? unmerged.exec(record))?.[1];
    if (!path) return null;
    paths.add(path);
    if (record.startsWith("2 ")) {
      const original = entries[++i];
      if (!original) return null;
      paths.add(original);
    }
  }
  return { branch: head === "(detached)" ? null : head, paths: [...paths] };
}

export async function collectRepoState(
  cwd: string,
  deps: { logger: Logger; macOSAdvisory?: false } | { macOSAdvisory: true },
): Promise<RepoState> {
  try {
    if (deps.macOSAdvisory && process.platform !== "darwin") throw new Error("No system Git");
    // Even read-only status can execute clean/process filters while refreshing
    // file stat data. Refuse rather than run them or misreport with filters disabled.
    const git = gitRunner(cwd, deps.macOSAdvisory ?? false);
    const configKeys = (await git(["config", "--includes", "--null", "--name-only", "--list"]))
      .toString()
      .split("\0");
    if (configKeys.some((key) => /^filter\..*\.(clean|process)$/is.test(key))) {
      throw new Error("External Git filters are configured");
    }
    if (configKeys.includes("core.worktree")) throw new Error("Configured Git worktree");

    // Reading a split index can freshen its backing file even without optional
    // locks. Check for backing files (including stale ones) without loading the
    // index; even `rev-parse --shared-index-path` would read it.
    const gitDir = new TextDecoder("utf-8", { fatal: true })
      .decode(await git(["rev-parse", "--absolute-git-dir"]))
      .replace(process.platform === "win32" ? /\r?\n$/ : /\n$/, "");
    if (
      !isAbsolute(gitDir) ||
      (await readdir(gitDir)).some((name) => /^sharedindex\./i.test(name))
    ) {
      throw new Error("Git index location unavailable or split index possible");
    }
    const snapshot = parsePorcelainPaths(
      await git([
        "-c",
        "core.fsmonitor=false",
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--no-ahead-behind",
        "--untracked-files=all",
        "--renames",
        "--ignore-submodules=dirty",
      ]),
    );
    if (!snapshot) throw new Error("Invalid Git status snapshot");

    // Retained for legacy callers; history is best-effort and is not status evidence.
    const recentCommits = deps.macOSAdvisory
      ? []
      : await git(["log", "--no-show-signature", "--oneline", "-n", "5"])
          .then((out) => nonEmptyLines(out.toString()))
          .catch(() => []);
    return {
      branch: snapshot.branch,
      git_status: snapshot.paths.length ? "Changed paths observed." : "",
      changed_files: snapshot.paths,
      recent_commits: recentCommits,
      isRepo: true,
    };
  } catch {
    if (!deps.macOSAdvisory) deps.logger.info("repo-state: Git workspace status unavailable");
    return { branch: null, git_status: null, changed_files: [], recent_commits: [], isRepo: false };
  }
}
