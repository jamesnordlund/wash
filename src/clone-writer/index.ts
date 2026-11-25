import type { Clock, UuidGen, Logger } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";

/**
 * Structural view of the discovery module's `SessionSource`. Declared here so the
 * clone writer compiles and is testable independently; the discovery module
 * finalizes a structurally-compatible type.
 */
export interface SessionSource {
  kind: "jsonl" | "export" | "stdin";
  originalPath: string | null;
  snapshotPath: string;
  snapshotRoot?: string;
  encodedCwd: string | null;
}

export interface CloneRequest {
  transcript: ParsedTranscript;
  preserveThroughIndex: number;
  tail: ReplacementTail;
  source: SessionSource;
  newSessionId: string;
}

export interface StagedCloneResult {
  /** Private candidate used by validation; never a resumable session path. */
  candidatePath: string;
  /** Final resumable path, which must not exist until `publish` succeeds. */
  clonePath: string;
  newSessionId: string;
  /** Planned final backup path. It does not exist until publish succeeds. */
  backupPath: string;
  /** Immutable bytes used to create the backup after candidate validation. */
  sourceSnapshotPath?: string;
  degraded: boolean;
  stagingDir: string;
  expectedLeafUuid: string;
}

export type CloneResult = Omit<
  StagedCloneResult,
  "candidatePath" | "stagingDir" | "sourceSnapshotPath"
>;

export interface CloneWriterDeps {
  uuid: UuidGen;
  clock: Clock;
  logger: Logger;
  cwd: string;
}

export interface CloneWriter {
  stage(req: CloneRequest, deps: CloneWriterDeps): Promise<StagedCloneResult>;
  publish(staged: StagedCloneResult, deps: CloneWriterDeps): Promise<CloneResult>;
  discard(staged: StagedCloneResult, deps: CloneWriterDeps): Promise<void>;
  retract(published: CloneResult, deps: CloneWriterDeps): Promise<void>;
}

export { JsonlCloneWriter } from "./jsonl-writer.js";
export {
  CLAUDE_SESSION_ADAPTER,
  isTestedClaudeVersion,
  recognizeClaudeSession,
  type AdapterRecognition,
} from "./adapter.js";
