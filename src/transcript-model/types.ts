export type RecordType =
  | "user"
  | "assistant"
  | "mode"
  | "permission-mode"
  | "file-history-snapshot"
  | "last-prompt"
  | "system"
  | "ai-title"
  | "queue-operation"
  | "attachment"
  | "wash-provenance"
  | "unknown";

export interface TranscriptRecord {
  index: number;
  type: RecordType;
  raw: string;
  uuid: string | null;
  parentUuid: string | null;
  sessionId: string | null;
  isSidechain: boolean;
  isMessage: boolean;
  isMeta: boolean;
  isCompaction: boolean;
  isSlashCommandActivity: boolean;
  toolUseIds: string[];
  toolResultIds: string[];
  parsed: unknown | null;
}

export interface ToolPair {
  assistantIndex: number;
  userIndex: number;
  toolUseId: string;
}

export interface SidechainSpan {
  startIndex: number;
  endIndex: number;
}

export interface LogicalTurn {
  turnNumber: number;
  startIndex: number;
  endIndex: number;
}

export interface ParsedTranscript {
  records: TranscriptRecord[];
  toolPairs: ToolPair[];
  sidechainSpans: SidechainSpan[];
  compactionIndices: number[];
  washInvocationIndex: number | null;
  schemaFingerprint: {
    cli_version: string | null;
    observed_record_types: string[];
  };
  logicalTurns: LogicalTurn[];
}
