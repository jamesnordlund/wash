import { readFile, readdir, realpath, stat, lstat, mkdtemp, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import type { Clock, Logger } from "../core/index.js";
import { WashAbort } from "../core/index.js";
import { encodeCwd, resolveProjectSessionDir } from "./encode.js";

export type SourceKind = "jsonl" | "export" | "stdin";

export interface SessionSource {
  kind: SourceKind;
  originalPath: string | null;
  snapshotPath: string;
  /** Private temporary directory owned by this source and removed by the pipeline. */
  snapshotRoot: string;
  encodedCwd: string | null;
}

export interface DiscoveryDeps {
  clock: Clock;
  logger: Logger;
  homeDir: string;
  cwd: string;
  /** Filesystem-proven spellings of cwd that may retain existing persisted keys. */
  sessionRoots?: readonly string[];
  interactive: boolean;
  /**
   * Bare session UUID of the Claude Code session this process is running inside
   * (from CLAUDE_CODE_SESSION_ID), or null/absent when not running inside one.
   * When set, `--input auto` resolves the active session's transcript directly
   * instead of guessing by mtime.
   */
  activeSessionId?: string | null;
}

/** Two sessions are "ambiguously recent" when their mtimes fall within this window. */
const AMBIGUITY_WINDOW_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Normalize a CLAUDE_CODE_SESSION_ID env value to the bare UUID used in transcript
 * filenames. The env-vars docs describe a `session_`-prefixed form while observed
 * values are bare UUIDs — accept both. Returns null for unset/empty values.
 */
export function normalizeSessionId(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const bare = raw.startsWith("session_") ? raw.slice("session_".length) : raw;
  return bare.length > 0 ? bare : null;
}

interface Candidate {
  path: string;
  mtimeMs: number;
  identity: string;
}

/** Clone lineage is external to the vendor JSONL and keyed by clone session id. */
async function publishedCloneIds(cwd: string): Promise<Set<string>> {
  const ids = new Set<string>();
  const dir = join(cwd, ".claude", "washes");
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return ids;
  }
  for (const entry of entries) {
    if (!entry.endsWith("-wash.ready")) continue;
    try {
      const ready = JSON.parse(await readFile(join(dir, entry), "utf8")) as {
        manifest?: unknown;
        manifest_sha256?: unknown;
        clone_session_id?: unknown;
      };
      if (
        typeof ready.manifest !== "string" ||
        !ready.manifest.endsWith("-wash.json") ||
        typeof ready.manifest_sha256 !== "string" ||
        typeof ready.clone_session_id !== "string"
      ) {
        continue;
      }
      const manifestText = await readFile(join(dir, ready.manifest), "utf8");
      if (createHash("sha256").update(manifestText).digest("hex") !== ready.manifest_sha256)
        continue;
      const manifest = JSON.parse(manifestText) as {
        whitewashed_session?: { session_id?: unknown };
      };
      const id = manifest.whitewashed_session?.session_id;
      if (typeof id === "string" && id === ready.clone_session_id) ids.add(id);
    } catch {
      // A malformed/partial manifest is not trusted as lineage evidence.
    }
  }
  return ids;
}

async function listCandidateSessions(
  dirs: ReadonlyMap<string, string>,
  excludedSessionIds: Set<string>,
  exactSessionId?: string,
): Promise<Candidate[]> {
  const candidates = new Map<string, Candidate>();
  for (const [dir, directoryIdentity] of dirs) {
    let currentIdentity: string;
    try {
      currentIdentity = await realpath(dir);
    } catch {
      throw new WashAbort(
        "no-clone-possible",
        "an authorized project session directory became unavailable during discovery",
      );
    }
    if (currentIdentity !== directoryIdentity) {
      throw new WashAbort(
        "no-clone-possible",
        "an authorized project session directory changed during discovery",
      );
    }

    let entries: string[];
    if (exactSessionId === undefined) {
      try {
        entries = await readdir(dir);
      } catch {
        throw new WashAbort(
          "no-clone-possible",
          "an authorized project session directory could not be read",
        );
      }
    } else {
      entries = [`${exactSessionId}.jsonl`];
    }

    for (const entry of entries) {
      if (!entry.endsWith(".jsonl")) continue;
      const sessionId = entry.slice(0, -".jsonl".length);
      if (excludedSessionIds.has(sessionId)) continue;
      const path = join(dir, entry);
      let info;
      try {
        info = await lstat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new WashAbort(
          "no-clone-possible",
          "a session candidate could not be inspected during discovery",
        );
      }
      if (!info.isFile()) {
        throw new WashAbort(
          "no-clone-possible",
          "a discovered session source is not a non-symlink regular file",
        );
      }
      try {
        if ((await realpath(dirname(path))) !== directoryIdentity) {
          throw new WashAbort(
            "no-clone-possible",
            "a discovered session source escaped its authorized session directory",
          );
        }
        const canonicalPath = await realpath(path);
        const identity = info.ino !== 0 ? `${info.dev}:${info.ino}` : canonicalPath;
        const previous = candidates.get(sessionId);
        if (previous !== undefined) {
          if (previous.identity !== identity) {
            throw new WashAbort(
              "ambiguous-discovery-noninteractive-declined",
              "distinct files claim the same session ID across authorized project session directories",
            );
          }
          continue;
        }
        candidates.set(sessionId, { path, mtimeMs: info.mtimeMs, identity });
      } catch (error) {
        if (error instanceof WashAbort) throw error;
        throw new WashAbort(
          "no-clone-possible",
          "a discovered session source could not be bound to its authorized session directory",
        );
      }
    }
  }
  return [...candidates.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function askForSelection(candidates: Candidate[], logger: Logger): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!candidate) continue;
    const { path, mtimeMs } = candidate;
    logger.info(`  [${i}] ${basename(path)}  (${new Date(mtimeMs).toISOString()})`);
  }
  const answer = await new Promise<string>((resolve) => {
    rl.question("Select a session index: ", (a) => resolve(a.trim()));
  });
  rl.close();
  const idx = /^\d+$/.test(answer) ? Number(answer) : Number.NaN;
  if (!Number.isSafeInteger(idx) || idx < 0 || idx >= candidates.length) {
    throw new WashAbort("ambiguous-discovery-noninteractive-declined", "no valid session selected");
  }
  return candidates[idx]!.path;
}

async function resolveAuto(deps: DiscoveryDeps): Promise<string> {
  const activeSessionId = deps.activeSessionId ?? null;
  if (activeSessionId !== null && !UUID.test(activeSessionId)) {
    throw new WashAbort(
      "no-clone-possible",
      "CLAUDE_CODE_SESSION_ID must be a valid canonical UUID",
    );
  }

  let canonicalCwd: string;
  try {
    canonicalCwd = await realpath(deps.cwd);
  } catch {
    throw new WashAbort("no-clone-possible", "the project root is unavailable");
  }

  const computedDirs: string[] = [];
  for (const root of [deps.cwd, ...(deps.sessionRoots ?? [])]) {
    try {
      if ((await realpath(root)) !== canonicalCwd) continue;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw new WashAbort(
        "no-clone-possible",
        "a filesystem-proven project root spelling could not be verified during discovery",
      );
    }
    const dir = resolveProjectSessionDir(root, deps.homeDir);
    if (!computedDirs.includes(dir)) computedDirs.push(dir);
  }

  const directoryStates: Array<[string, string, boolean]> = [];
  for (const dir of computedDirs) {
    let info;
    try {
      info = await lstat(dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw new WashAbort(
        "no-clone-possible",
        "a computed project session path could not be inspected during discovery",
      );
    }
    if (!info.isDirectory() && !info.isSymbolicLink()) {
      throw new WashAbort(
        "no-clone-possible",
        "a computed project session path is not a directory",
      );
    }
    try {
      const identity = await realpath(dir);
      if (!(await stat(identity)).isDirectory()) {
        throw new WashAbort(
          "no-clone-possible",
          "a computed project session path does not resolve to a directory",
        );
      }
      directoryStates.push([dir, identity, info.isSymbolicLink()]);
    } catch (error) {
      if (error instanceof WashAbort) throw error;
      throw new WashAbort(
        "no-clone-possible",
        "a project session directory alias escapes the authorized computed keys",
      );
    }
  }

  for (const [, identity, isAlias] of directoryStates) {
    if (
      isAlias &&
      !directoryStates.some(
        ([, otherIdentity, otherIsAlias]) => otherIdentity === identity && !otherIsAlias,
      )
    ) {
      throw new WashAbort(
        "no-clone-possible",
        "a project session directory alias escapes the authorized computed keys",
      );
    }
  }

  const dirs = new Map<string, string>();
  const seenDirs = new Set<string>();
  for (const [dir, identity] of directoryStates) {
    if (seenDirs.has(identity)) continue;
    seenDirs.add(identity);
    dirs.set(dir, identity);
  }

  // When running inside a Claude Code session, the active session's transcript is
  // known exactly — no mtime guessing. The wash-clone exclusion deliberately does
  // not apply here: a resumed clone that is now the active session is a legitimate
  // wash target. A valid UUID can still name a file that does not exist, so fall
  // back to the existing mtime behavior only after bounded exact lookup.
  if (activeSessionId !== null) {
    const activeCandidates = await listCandidateSessions(dirs, new Set(), activeSessionId);
    if (activeCandidates.length === 1) {
      const activePath = activeCandidates[0]!.path;
      deps.logger.info(
        `session-discovery: resolved active session from CLAUDE_CODE_SESSION_ID (${basename(activePath)})`,
      );
      return activePath;
    }
    deps.logger.warn(
      "session-discovery: the valid CLAUDE_CODE_SESSION_ID was not found in the proven project session directories; falling back to mtime-based discovery",
    );
  }

  const candidates = await listCandidateSessions(dirs, await publishedCloneIds(deps.cwd));
  if (candidates.length === 0) {
    throw new WashAbort(
      "no-clone-possible",
      "no session JSONL found in a proven project directory",
    );
  }
  if (candidates.length === 1) {
    return candidates[0]!.path;
  }

  const newest = candidates[0]!;
  const second = candidates[1]!;
  const ambiguous = newest.mtimeMs - second.mtimeMs < AMBIGUITY_WINDOW_MS;
  if (ambiguous && deps.interactive) {
    return askForSelection(candidates, deps.logger);
  }
  if (ambiguous) {
    deps.logger.warn(
      `session-discovery: multiple recent sessions; picking newest (${basename(newest.path)}). Use --input to choose explicitly.`,
    );
  }
  return newest.path;
}

/**
 * Always copy the source to a fresh temp file; downstream analysis reads the
 * snapshot, never the live session. The live file may still
 * be appended to by the harness while we work.
 */
export async function snapshotCopy(
  path: string,
  _deps: DiscoveryDeps,
): Promise<{ snapshotPath: string; snapshotRoot: string }> {
  const dir = await mkdtemp(join(tmpdir(), "wash-snap-"));
  const snapshotPath = join(dir, basename(path));
  try {
    await copyFile(path, snapshotPath);
    return { snapshotPath, snapshotRoot: dir };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Release the immutable source snapshot on every pipeline exit path. */
export async function disposeSource(source: SessionSource): Promise<void> {
  await rm(source.snapshotRoot, { recursive: true, force: true });
}

export async function discoverSource(opts: {
  input: "auto" | string;
  deps: DiscoveryDeps;
}): Promise<SessionSource> {
  const { input, deps } = opts;
  const originalPath = input === "auto" ? await resolveAuto(deps) : input;
  deps.logger.info(`session-discovery: source = ${originalPath}`);
  const { snapshotPath, snapshotRoot } = await snapshotCopy(originalPath, deps);
  return {
    kind: "jsonl",
    originalPath,
    snapshotPath,
    snapshotRoot,
    encodedCwd: encodeCwd(deps.cwd),
  };
}
