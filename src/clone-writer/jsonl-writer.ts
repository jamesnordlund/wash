import { mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, join, basename } from "node:path";
import type { CloneRequest, CloneResult, CloneWriter, CloneWriterDeps } from "./index.js";
import { chainSyntheticRecords } from "./chain.js";

/** No-colon, NTFS-safe UTC timestamp: `2026-07-07T21-14-33Z`. */
function washTimestamp(now: Date): string {
  return now.toISOString().slice(0, 19).replace(/:/g, "-") + "Z";
}

function sourceStem(req: CloneRequest): string {
  const path = req.source.originalPath;
  if (path !== null) return basename(path).replace(/\.jsonl$/i, "");
  const firstSession = req.transcript.records.find(
    (r) => r.sessionId !== null,
  )?.sessionId;
  return firstSession ?? "session";
}

/**
 * The directory the clone is written to: the source project dir (same directory
 * as the original session file). Falls back to the snapshot's directory when the
 * original path is unknown (export/stdin sources).
 */
function cloneDir(req: CloneRequest): string {
  const path = req.source.originalPath ?? req.source.snapshotPath;
  return dirname(path);
}

/**
 * Primary writer: byte-exact prefix copy
 * with `sessionId` rewritten, synthetic tail chained with fresh UUIDs, leafUuid
 * reconciled, `<newSessionId>.jsonl` written in the source project dir, and a
 * byte-for-byte backup of the source snapshot kept under
 * `.claude/washes/backups/`. The original is never touched.
 */
export const JsonlCloneWriter: CloneWriter = {
  kind: "jsonl",

  async write(req: CloneRequest, deps: CloneWriterDeps): Promise<CloneResult> {
    const { preserved, synthetic } = chainSyntheticRecords(
      req.transcript,
      req.preserveThroughIndex,
      req.tail,
      req.newSessionId,
      deps.uuid,
      deps.clock,
    );

    const lines = [
      ...preserved.map((p) => p.raw),
      ...synthetic.map((s) => s.raw),
    ];
    const body = lines.join("\n") + "\n";

    const dir = cloneDir(req);
    const clonePath = join(dir, `${req.newSessionId}.jsonl`);
    await mkdir(dir, { recursive: true });
    await writeFile(clonePath, body, "utf8");

    const backupPath = await writeBackup(req, deps);

    deps.logger.info(
      `clone-writer: wrote ${clonePath} (${preserved.length} preserved + ${synthetic.length} synthetic)`,
    );

    return {
      clonePath,
      newSessionId: req.newSessionId,
      backupPath,
      degraded: false,
    };
  },
};

/**
 * Byte-for-byte snapshot of the source under
 * `<cwd>/.claude/washes/backups/<TS>Z-<stem>.jsonl`. Reads the
 * read-safe snapshot copy so the live original is never opened here.
 */
async function writeBackup(
  req: CloneRequest,
  deps: CloneWriterDeps,
): Promise<string> {
  const backupDir = join(deps.cwd, ".claude", "washes", "backups");
  const ts = washTimestamp(deps.clock.now());
  const backupPath = join(backupDir, `${ts}-${sourceStem(req)}.jsonl`);

  const bytes = await readFile(req.source.snapshotPath);
  await mkdir(backupDir, { recursive: true });
  await writeFile(backupPath, bytes);
  return backupPath;
}
