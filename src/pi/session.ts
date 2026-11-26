import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open as openFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

export interface PiMessage {
  role: string;
  content?: unknown;
  summary?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  stopReason?: unknown;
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
  source: PiSession;
}

type CapturedSnapshot = Snapshot & {
  workspace: string;
  dir: string;
  bytes: Buffer;
  publicationRefusal?: string;
  assertFresh(active: ActiveSession, cwd: string): Promise<void>;
};

async function sessionBytes(file: string): Promise<Buffer> {
  const handle = await openFile(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > MAX_SESSION_BYTES || info.size < 1n)
      throw new Error("Pi source is not a supported regular session file");
    const same = (other: typeof info) =>
      info.dev === other.dev &&
      info.ino === other.ino &&
      info.size === other.size &&
      info.mtimeNs === other.mtimeNs &&
      info.ctimeNs === other.ctimeNs;
    const bytes = Buffer.alloc(Number(info.size));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (
      bytesRead !== bytes.length ||
      bytes.at(-1) !== 10 ||
      !same(await handle.stat({ bigint: true })) ||
      !same(await lstat(file, { bigint: true }))
    )
      throw new Error("Pi source changed during capture or is incomplete");
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function snapshotSession(
  active: ActiveSession,
  cwd: string,
  inMemory: (cwd: string, entries: unknown[]) => PiSession,
): Promise<CapturedSnapshot> {
  const file = active.getSessionFile();
  const sourceId = active.getSessionId();
  const leaf = active.getLeafId();
  if (!file || !leaf || !identifier.test(sourceId) || !identifier.test(leaf))
    throw new Error("Wash needs an active, persisted Pi session");
  const dir = resolve(active.getSessionDir());
  if (dirname(file) !== dir || resolve(file) !== file)
    throw new Error("Pi source is not directly inside its session directory");
  const bytes = await sessionBytes(file);
  const { header, entries } = parseSession(bytes);
  const publicationRefusal = persistedReviewRefusal(header, entries);
  if (header.id !== sourceId || !isAbsolute(header.cwd))
    throw new Error("Pi source format or identity is not supported");
  const workspace = await realpath(cwd);
  if ((await realpath(header.cwd)) !== workspace)
    throw new Error("Pi source workspace does not match this invocation");
  const revision = digest(bytes);
  const source = inMemory(header.cwd, [header, ...entries]);
  const branch = source.getBranch(leaf);
  if (
    source.getHeader()?.cwd !== header.cwd ||
    source.getSessionId() !== sourceId ||
    !isDeepStrictEqual(source.getEntries(), entries) ||
    branch.at(-1)?.id !== leaf ||
    !isDeepStrictEqual(branch, active.getBranch())
  )
    throw new Error("Pi could not reopen the same active branch from the source snapshot");
  const assertFresh = async (current: ActiveSession, currentCwd: string) => {
    if (
      (await realpath(currentCwd)) !== workspace ||
      (await realpath(header.cwd)) !== workspace ||
      digest(await sessionBytes(file)) !== revision ||
      current.getSessionFile() !== file ||
      current.getSessionId() !== sourceId ||
      current.getLeafId() !== leaf ||
      resolve(current.getSessionDir()) !== dir ||
      !isDeepStrictEqual(branch, current.getBranch())
    )
      throw new Error("Pi source changed; run /wash again to review a fresh plan");
  };
  await assertFresh(active, cwd);
  source.branch(leaf);
  return {
    sourceId,
    revision,
    leaf,
    dir,
    workspace,
    bytes,
    source,
    publicationRefusal,
    assertFresh,
  };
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
  return { header: { ...header, cwd: header.cwd, id: header.id }, entries };
}

// Check decoded JSON, not its escaped bytes or just Wash's snippets. Pi can
// render saved fields like errorMessage, metadata, and sibling labels itself.
function persistedReviewRefusal(
  header: unknown,
  entries: readonly (Record<string, unknown> | null)[],
): string | undefined {
  const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u;
  function safe(value: unknown, depth = 0): boolean {
    if (depth > 64) return false;
    if (typeof value === "string") return !unsafe.test(value.replaceAll("\n", ""));
    if (value === null || typeof value !== "object") return true;
    return Object.entries(value).every(
      ([key, child]) => !unsafe.test(key) && safe(child, depth + 1),
    );
  }
  if (!safe(header) || entries.some((entry) => !safe(entry)))
    return "saved Pi fields cannot be safely rendered on the operator terminal";
  if (entries.some((entry) => entry?.type === "label"))
    return "Pi can copy session-wide labels from discarded history";
  return undefined;
}

export interface ExpectedPrefix {
  cwd: string;
  context: PiContext;
  entries: readonly PiEntry[];
}

// Shared read-only validation for the development publisher's native readback.
export const sessionReadback = {
  digest,
  identifier,
  parseSession,
  persistedReviewRefusal,
  sessionBytes,
};
