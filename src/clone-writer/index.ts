import type { Clock, UuidGen, Logger, WashOptions } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";
import { JsonlCloneWriter } from "./jsonl-writer.js";

/**
 * Structural view of the discovery module's `SessionSource`. Declared here so the
 * clone writer compiles and is testable independently; the discovery module
 * finalizes a structurally-compatible type.
 */
export interface SessionSource {
  kind: "jsonl" | "export" | "stdin";
  originalPath: string | null;
  snapshotPath: string;
  encodedCwd: string | null;
}

export interface CloneRequest {
  transcript: ParsedTranscript;
  preserveThroughIndex: number;
  tail: ReplacementTail;
  source: SessionSource;
  newSessionId: string;
}

export interface CloneResult {
  clonePath: string;
  newSessionId: string;
  backupPath: string;
  degraded: boolean;
}

export interface CloneWriterDeps {
  uuid: UuidGen;
  clock: Clock;
  logger: Logger;
  cwd: string;
}

export interface CloneWriter {
  readonly kind: "jsonl" | "fork-session" | "continuation-fallback";
  write(req: CloneRequest, deps: CloneWriterDeps): Promise<CloneResult>;
}

/**
 * Pick the clone writer. The JSONL clone writer is primary; the degraded
 * continuation fallback is selected only for non-JSONL sources (export/stdin),
 * where a resumable clone cannot be minted.
 */
export function selectCloneWriter(opts: WashOptions): CloneWriter {
  void opts;
  return JsonlCloneWriter;
}

export { JsonlCloneWriter } from "./jsonl-writer.js";
export { ContinuationFallbackWriter, ForkSessionAdapter } from "./fallback.js";
