import { mkdir, writeFile, readFile, mkdtemp, rename, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join, basename } from "node:path";
import type {
  CloneRequest,
  CloneResult,
  CloneWriter,
  CloneWriterDeps,
  StagedCloneResult,
} from "./index.js";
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
 * with `sessionId` rewritten, one native corrective user turn chained with a
 * fresh UUID, and any preserved leafUuid reconciled. The candidate stays in a
 * private same-filesystem staging directory until validation. A byte-for-byte
 * backup of the source snapshot is kept under
 * `.claude/washes/backups/`. The original is never touched.
 */
export const JsonlCloneWriter: CloneWriter = {
  kind: "jsonl",

  async stage(req: CloneRequest, deps: CloneWriterDeps): Promise<StagedCloneResult> {
    const { preserved, synthetic, finalLeafUuid } = chainSyntheticRecords(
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
    const stagingDir = await mkdtemp(join(dir, `.wash-stage-${req.newSessionId}-`));
    const candidatePath = join(stagingDir, `${req.newSessionId}.jsonl`);
    try {
      await writeFile(candidatePath, body, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      await rm(stagingDir, { recursive: true, force: true });
      throw error;
    }

    deps.logger.info(
      `clone-writer: staged private candidate (${preserved.length} preserved + ${synthetic.length} synthetic)`,
    );

    return {
      candidatePath,
      clonePath,
      newSessionId: req.newSessionId,
      backupPath: plannedBackupPath(req, deps),
      sourceSnapshotPath: req.source.snapshotPath,
      degraded: false,
      stagingDir,
      expectedLeafUuid: finalLeafUuid,
    };
  },

  async publish(
    staged: StagedCloneResult,
    deps: CloneWriterDeps,
  ): Promise<CloneResult> {
    try {
      await stat(staged.clonePath);
      throw new Error(`clone-writer: refusing to replace existing session ${staged.clonePath}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(staged.candidatePath, staged.clonePath);
    let backupPublished = false;
    try {
      if (!staged.sourceSnapshotPath) {
        throw new Error("clone-writer: staged source snapshot is unavailable");
      }
      await publishBackup(
        staged.sourceSnapshotPath,
        staged.backupPath,
      );
      backupPublished = true;
      await rm(staged.stagingDir, { recursive: true, force: true });
    } catch (error) {
      await rm(staged.clonePath, { force: true });
      if (backupPublished) await rm(staged.backupPath, { force: true });
      throw error;
    }
    deps.logger.info(`clone-writer: atomically published ${staged.clonePath}`);
    return {
      clonePath: staged.clonePath,
      newSessionId: staged.newSessionId,
      backupPath: staged.backupPath,
      degraded: staged.degraded,
      expectedLeafUuid: staged.expectedLeafUuid,
    };
  },

  async discard(staged: StagedCloneResult, deps: CloneWriterDeps): Promise<void> {
    await rm(staged.stagingDir, { recursive: true, force: true });
    deps.logger.info("clone-writer: discarded staged candidate");
  },

  async retract(published: CloneResult, deps: CloneWriterDeps): Promise<void> {
    await rm(published.clonePath, { force: true });
    if (published.backupPath) {
      await rm(published.backupPath, { force: true });
      try {
        await rmdir(dirname(published.backupPath));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
      }
    }
    deps.logger.warn("clone-writer: retracted failed published candidate");
  },
};

/**
 * Byte-for-byte snapshot of the source under
 * `<cwd>/.claude/washes/backups/<TS>Z-<stem>.jsonl`. Reads the
 * read-safe snapshot copy so the live original is never opened here.
 */
function plannedBackupPath(
  req: CloneRequest,
  deps: CloneWriterDeps,
): string {
  const backupDir = join(deps.cwd, ".claude", "washes", "backups");
  const ts = washTimestamp(deps.clock.now());
  return join(backupDir, `${ts}-${sourceStem(req)}.jsonl`);
}

async function publishBackup(snapshotPath: string, backupPath: string): Promise<void> {
  const bytes = await readFile(snapshotPath);
  await mkdir(dirname(backupPath), { recursive: true, mode: 0o700 });
  await writeFile(backupPath, bytes, { flag: "wx", mode: 0o600 });
}
