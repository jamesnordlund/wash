import { mkdir, writeFile, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  CloneRequest,
  CloneResult,
  CloneWriter,
  CloneWriterDeps,
  StagedCloneResult,
} from "./index.js";

function washTimestamp(now: Date): string {
  return now.toISOString().slice(0, 19).replace(/:/g, "-") + "Z";
}

/**
 * Degraded writer: when a full JSONL clone cannot be produced,
 * emit a continuation file carrying the synthetic tail plus manual resume
 * instructions, and flag the result as degraded so the pipeline surfaces the
 * limitation instead of a resumable session id. Never touches the original.
 */
export const ContinuationFallbackWriter: CloneWriter = {
  kind: "continuation-fallback",

  async stage(req: CloneRequest, deps: CloneWriterDeps): Promise<StagedCloneResult> {
    const dir = dirname(req.source.originalPath ?? req.source.snapshotPath);
    const ts = washTimestamp(deps.clock.now());
    const clonePath = join(dir, `${ts}-continuation.md`);
    const stagingDir = await mkdtemp(join(dir, ".wash-stage-continuation-"));
    const candidatePath = join(stagingDir, `${ts}-continuation.md`);

    const parts = [
      "# Whitewash continuation (degraded)",
      "",
      "A full JSONL clone could not be produced. Resume manually from the",
      "original session, then paste the corrective context below as your next turn.",
      "",
      "## Corrective context (paste as the next user message)",
      "",
      req.tail.syntheticUserMessage,
    ];
    if (req.tail.syntheticAssistantMessage !== null) {
      parts.push("", "## Suggested acknowledgment", "", req.tail.syntheticAssistantMessage);
    }

    await mkdir(dir, { recursive: true });
    await writeFile(candidatePath, parts.join("\n") + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });

    deps.logger.warn(
      "clone-writer: degraded continuation staged privately",
    );

    return {
      candidatePath,
      clonePath,
      newSessionId: req.newSessionId,
      backupPath: "",
      degraded: true,
      stagingDir,
      expectedLeafUuid: "",
    };
  },

  async publish(staged: StagedCloneResult, _deps: CloneWriterDeps): Promise<CloneResult> {
    await rename(staged.candidatePath, staged.clonePath);
    await rm(staged.stagingDir, { recursive: true, force: true });
    return {
      clonePath: staged.clonePath,
      newSessionId: staged.newSessionId,
      backupPath: staged.backupPath,
      degraded: staged.degraded,
      expectedLeafUuid: staged.expectedLeafUuid,
    };
  },

  async discard(staged: StagedCloneResult, _deps: CloneWriterDeps): Promise<void> {
    await rm(staged.stagingDir, { recursive: true, force: true });
  },
  async retract(published: CloneResult, _deps: CloneWriterDeps): Promise<void> {
    await rm(published.clonePath, { force: true });
  },
};

/**
 * Documented alternative: `claude --fork-session` produces
 * a prefix-preserving copy under a new session id, but copies the tail verbatim —
 * it cannot substitute a synthetic corrective tail, which is the point of `/wash`.
 * Retained as a documented stub; not wired into `selectCloneWriter`.
 */
export const ForkSessionAdapter: CloneWriter = {
  kind: "fork-session",

  async stage(req: CloneRequest, _deps: CloneWriterDeps): Promise<StagedCloneResult> {
    void req;
    throw new Error(
      "ForkSessionAdapter is a documented stub: native --fork-session cannot substitute a synthetic corrective tail; use JsonlCloneWriter.",
    );
  },
  async publish(_staged: StagedCloneResult, _deps: CloneWriterDeps): Promise<CloneResult> {
    throw new Error("ForkSessionAdapter cannot publish a staged clone");
  },
  async discard(_staged: StagedCloneResult, _deps: CloneWriterDeps): Promise<void> {},
  async retract(_published: CloneResult, _deps: CloneWriterDeps): Promise<void> {},
};
