import { createHash } from "node:crypto";
import { chmod, link, lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

export interface PiMessage {
  role: string;
  content?: unknown;
  summary?: unknown;
  toolCallId?: unknown;
  isError?: unknown;
}
export interface PiEntry {
  id: string;
  parentId: string | null;
  type: string;
  message?: PiMessage;
  targetId?: unknown;
  firstKeptEntryId?: unknown;
}
export interface PiContext {
  messages: readonly PiMessage[];
  thinkingLevel: string;
  model: unknown;
}
export interface ActiveSession {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getSessionDir(): string;
  getLeafId(): string | null;
  getBranch(leaf?: string): readonly PiEntry[];
}
export interface PiSession extends ActiveSession {
  getHeader(): { cwd: string; version?: number } | null;
  getEntries(): readonly PiEntry[];
  branch(leaf: string): void;
  buildSessionContext(): PiContext;
  buildSessionProjection(): PiContext & {
    entries: readonly { sourceEntry: PiEntry; messages: readonly PiMessage[] }[];
  };
  createBranchedSession(leaf: string): string | undefined;
  appendMessage(message: { role: "user"; content: string; timestamp: number }): string;
}
export type OpenSession = (file: string, sessionDir?: string) => PiSession;

const MAX_SESSION_BYTES = 32 * 1024 * 1024;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,191}$/;
const digest = (input: Buffer | string) => createHash("sha256").update(input).digest("hex");

export interface Snapshot {
  sourceId: string;
  revision: string;
  leaf: string;
  dir: string;
  stage: string;
  source: PiSession;
  assertFresh(active: ActiveSession): Promise<void>;
}

function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && !/^\.\.(?:[/\\]|$)/.test(rel));
}

async function sessionBytes(file: string): Promise<Buffer> {
  const info = await lstat(file);
  if (!info.isFile() || info.size > MAX_SESSION_BYTES)
    throw new Error("Pi source is not a supported regular session file");
  const bytes = await readFile(file);
  if (bytes.length !== info.size || !bytes.length || bytes.at(-1) !== 10)
    throw new Error("Pi source changed during capture or is incomplete");
  return bytes;
}

export async function snapshotSession(
  active: ActiveSession,
  open: OpenSession,
  defaultSessions: string,
): Promise<Snapshot> {
  const file = active.getSessionFile();
  const sourceId = active.getSessionId();
  const leaf = active.getLeafId();
  if (!file || !leaf || !identifier.test(sourceId))
    throw new Error("Wash needs an active, persisted Pi session");
  const dir = await realpath(active.getSessionDir());
  const defaultRoot = resolve(defaultSessions);
  const defaultReal = await realpath(defaultRoot).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return join(await realpath(dirname(defaultRoot)), basename(defaultRoot));
  });
  const stageParent = dirname(within(defaultReal, dir) ? defaultReal : dir);
  if (within(dir, stageParent) || within(defaultReal, stageParent))
    throw new Error("Pi session directories leave no private staging location");
  const bytes = await sessionBytes(file);
  const { header, entries } = parseSession(bytes);
  if (header.id !== sourceId) throw new Error("Pi source format or identity is not supported");
  const revision = digest(bytes);
  const assertFresh = async (current: ActiveSession) => {
    if (
      current.getSessionFile() !== file ||
      current.getSessionId() !== sourceId ||
      current.getLeafId() !== leaf ||
      (await realpath(current.getSessionDir())) !== dir ||
      digest(await sessionBytes(file)) !== revision
    ) {
      throw new Error("Pi source changed; run /wash again to review a fresh plan");
    }
  };
  const stage = await mkdtemp(join(stageParent, ".wash-pi-"));
  try {
    await chmod(stage, 0o700);
    const path = join(stage, "snapshot.jsonl");
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    const source = open(path, stage);
    const branch = source.getBranch(leaf);
    if (
      source.getSessionId() !== sourceId ||
      !isDeepStrictEqual(source.getEntries(), entries) ||
      branch.at(-1)?.id !== leaf ||
      JSON.stringify(branch) !== JSON.stringify(active.getBranch()) ||
      !bytes.equals(await readFile(path))
    ) {
      throw new Error("Pi could not reopen the same active branch from the source snapshot");
    }
    await assertFresh(active);
    source.branch(leaf);
    return { sourceId, revision, leaf, dir, stage, source, assertFresh };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

function parseSession(bytes: Buffer) {
  const lines = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\n");
  if (lines.pop() !== "") throw new Error("Pi session is incomplete");
  const [header, ...entries] = lines.map(
    (line) => JSON.parse(line) as Record<string, unknown> | null,
  );
  if (header?.type !== "session" || header.version !== 3 || typeof header.cwd !== "string") {
    throw new Error("Pi session format is not supported");
  }
  const ids = new Set();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !identifier.test(entry.id) ||
      ids.has(entry.id) ||
      (entry.parentId !== null && !ids.has(entry.parentId))
    ) {
      throw new Error("Pi session has a malformed branch tree");
    }
    ids.add(entry.id);
  }
  return { header, entries };
}

export interface ExpectedPrefix {
  cwd: string;
  context: PiContext;
  entries: readonly PiEntry[];
}

export async function stageCandidate(snapshot: Snapshot, cut: string, message: string) {
  const source = snapshot.source;
  const path = source.createBranchedSession(cut);
  if (
    !path ||
    dirname(path) !== snapshot.stage ||
    path === join(snapshot.stage, "snapshot.jsonl")
  ) {
    throw new Error("Pi did not create a candidate in the private stage");
  }
  const correctionId = source.appendMessage({
    role: "user",
    content: message,
    timestamp: Date.now(),
  });
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1)
    throw new Error("Pi candidate is not a private regular file");
  await chmod(path, 0o600);
  return { path, id: source.getSessionId(), correctionId };
}

type Candidate = Awaited<ReturnType<typeof stageCandidate>>;

export async function verifyCandidate(
  open: OpenSession,
  candidate: Candidate,
  expected: ExpectedPrefix,
  sourceId: string,
  correction: string,
) {
  const bytes = await sessionBytes(candidate.path);
  const raw = parseSession(bytes);
  const loaded = open(candidate.path);
  const leaf = loaded.getBranch().at(-1);
  const prefixEntries = (entries: readonly PiEntry[]) =>
    entries.filter((e) => e.type !== "label").map(({ parentId: _parent, ...e }) => e);
  const entries = loaded.getBranch();
  const validTree =
    loaded.getEntries().length === entries.length &&
    entries.every((e, i) => e.parentId === (entries[i - 1]?.id ?? null));
  const { messages, ...settings } = loaded.buildSessionContext();
  const { messages: expectedMessages, ...expectedSettings } = expected.context;
  const last = messages.at(-1);
  if (
    !identifier.test(candidate.id) ||
    candidate.id === sourceId ||
    loaded.getSessionId() !== candidate.id ||
    loaded.getHeader()?.version !== 3 ||
    raw.header.cwd !== expected.cwd ||
    loaded.getHeader()?.cwd !== expected.cwd ||
    !isDeepStrictEqual(loaded.getEntries(), raw.entries) ||
    !bytes.equals(await sessionBytes(candidate.path)) ||
    !validTree ||
    leaf?.id !== candidate.correctionId ||
    leaf.type !== "message" ||
    leaf.message?.role !== "user" ||
    leaf.message.content !== correction ||
    !isDeepStrictEqual(prefixEntries(entries.slice(0, -1)), prefixEntries(expected.entries)) ||
    !isDeepStrictEqual(settings, expectedSettings) ||
    !isDeepStrictEqual(messages.slice(0, -1), expectedMessages) ||
    last?.role !== "user" ||
    last.content !== correction
  ) {
    throw new Error("Pi candidate did not reopen with the approved prefix and exact user message");
  }
  return { ...candidate, method: "pi-session-manager", sha256: digest(bytes) } as const;
}

/** Publish a verified candidate without overwriting an existing session. */
export async function publishCandidate(
  candidate: Awaited<ReturnType<typeof verifyCandidate>>,
  dir: string,
): Promise<string> {
  const path = join(dir, basename(candidate.path));
  if (digest(await sessionBytes(candidate.path)) !== candidate.sha256) {
    throw new Error("Pi candidate changed after verification");
  }
  await link(candidate.path, path);
  return path;
}
