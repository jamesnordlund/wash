import { readFile, readdir, stat, mkdtemp, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { createInterface } from "node:readline";
import type { Clock, Logger } from "../core/index.js";
import { WashAbort } from "../core/index.js";
import { encodeCwd, resolveProjectSessionDir } from "./encode.js";

export type SourceKind = "jsonl" | "export" | "stdin";

export interface SessionSource {
  kind: SourceKind;
  originalPath: string | null;
  snapshotPath: string;
  encodedCwd: string | null;
}

export interface DiscoveryDeps {
  clock: Clock;
  logger: Logger;
  homeDir: string;
  cwd: string;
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
}

/**
 * A JSONL file is a wash OUTPUT (a clone) — and therefore excluded from
 * `--input auto` discovery — only when it carries the precise provenance marker
 * every clone embeds. A session that merely discusses washing, or that once ran
 * `/wash`, is a legitimate future wash target and is NOT excluded. Both
 * substrings must be present, so prose that quotes
 * `"washClone":true` without the `wash-provenance` type is not misclassified.
 */
function isWashClone(content: string): boolean {
  return (
    content.includes('"type":"wash-provenance"') &&
    content.includes('"washClone":true')
  );
}

function firstUserMessageExcerpt(content: string): string {
  const line = content.split("\n").find((l) => l.includes('"type":"user"'));
  if (line === undefined) return "(no user message)";
  try {
    const parsed = JSON.parse(line) as {
      message?: { content?: unknown };
    };
    const c = parsed.message?.content;
    const text = typeof c === "string" ? c : JSON.stringify(c);
    return text.slice(0, 60);
  } catch {
    return "(unparseable first line)";
  }
}

async function listCandidateSessions(dir: string): Promise<Candidate[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const candidates: Candidate[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".jsonl")) continue;
    const path = join(dir, entry);
    let content: string;
    try {
      content = await readFile(path, "utf8");
    } catch {
      continue;
    }
    if (isWashClone(content)) continue;
    const info = await stat(path);
    candidates.push({ path, mtimeMs: info.mtimeMs });
  }
  return candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function askForSelection(
  candidates: Candidate[],
  logger: Logger,
): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  for (let i = 0; i < candidates.length; i++) {
    const { path, mtimeMs } = candidates[i];
    const excerpt = firstUserMessageExcerpt(await readFile(path, "utf8"));
    logger.info(
      `  [${i}] ${basename(path)}  (${new Date(mtimeMs).toISOString()})  "${excerpt}"`,
    );
  }
  const answer = await new Promise<string>((resolve) => {
    rl.question("Select a session index: ", (a) => resolve(a.trim()));
  });
  rl.close();
  const idx = Number.parseInt(answer, 10);
  if (Number.isNaN(idx) || idx < 0 || idx >= candidates.length) {
    throw new WashAbort(
      "ambiguous-discovery-noninteractive-declined",
      "no valid session selected",
    );
  }
  return candidates[idx].path;
}

async function resolveAuto(deps: DiscoveryDeps): Promise<string> {
  const dir = resolveProjectSessionDir(deps.cwd, deps.homeDir);

  // When running inside a Claude Code session, the active session's transcript is
  // known exactly — no mtime guessing. The wash-clone exclusion deliberately does
  // not apply here: a resumed clone that is now the active session is a legitimate
  // wash target. The env var can name a file that does not exist (e.g. transcript
  // persistence disabled by a CLAUDE_CODE_CHILD_SESSION leak), so validate and
  // fall back rather than trust it blindly.
  if (deps.activeSessionId) {
    const activePath = join(dir, `${deps.activeSessionId}.jsonl`);
    try {
      await stat(activePath);
      deps.logger.info(
        `session-discovery: resolved active session from CLAUDE_CODE_SESSION_ID (${basename(activePath)})`,
      );
      return activePath;
    } catch {
      deps.logger.warn(
        `session-discovery: CLAUDE_CODE_SESSION_ID is set but ${basename(activePath)} was not found in ${dir}; falling back to mtime-based discovery`,
      );
    }
  }

  const candidates = await listCandidateSessions(dir);
  if (candidates.length === 0) {
    throw new WashAbort(
      "no-clone-possible",
      `no session JSONL found in ${dir}`,
    );
  }
  if (candidates.length === 1) {
    return candidates[0].path;
  }

  const [newest, second] = candidates;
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
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wash-snap-"));
  const snapshotPath = join(dir, basename(path));
  await copyFile(path, snapshotPath);
  return snapshotPath;
}

export async function discoverSource(opts: {
  input: "auto" | string;
  deps: DiscoveryDeps;
}): Promise<SessionSource> {
  const { input, deps } = opts;
  const originalPath =
    input === "auto" ? await resolveAuto(deps) : input;
  deps.logger.info(`session-discovery: source = ${originalPath}`);
  const snapshotPath = await snapshotCopy(originalPath, deps);
  return {
    kind: "jsonl",
    originalPath,
    snapshotPath,
    encodedCwd: encodeCwd(deps.cwd),
  };
}
