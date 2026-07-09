import type {
  ParsedTranscript,
  TranscriptRecord,
} from "../../src/transcript-model/index.js";

type RecPatch = Partial<TranscriptRecord> & { type: TranscriptRecord["type"] };

let idCounter = 0;

export function rec(patch: RecPatch): TranscriptRecord {
  const index = patch.index ?? 0;
  const isMessage = patch.type === "user" || patch.type === "assistant";
  const uuid = patch.uuid ?? `u${idCounter++}`;
  return {
    index,
    type: patch.type,
    raw: patch.raw ?? JSON.stringify({ type: patch.type }),
    uuid,
    parentUuid: patch.parentUuid ?? null,
    sessionId: patch.sessionId ?? "sess-0",
    isSidechain: patch.isSidechain ?? false,
    isMessage: patch.isMessage ?? isMessage,
    isMeta: patch.isMeta ?? !isMessage,
    isCompaction: patch.isCompaction ?? false,
    isSlashCommandActivity: patch.isSlashCommandActivity ?? false,
    toolUseIds: patch.toolUseIds ?? [],
    toolResultIds: patch.toolResultIds ?? [],
    parsed: patch.parsed ?? null,
  };
}

export function transcript(
  records: TranscriptRecord[],
  overrides: Partial<ParsedTranscript> = {},
): ParsedTranscript {
  const reindexed = records.map((r, i) => ({ ...r, index: i }));
  return {
    records: reindexed,
    toolPairs: overrides.toolPairs ?? [],
    sidechainSpans: overrides.sidechainSpans ?? [],
    compactionIndices: overrides.compactionIndices ?? [],
    washInvocationIndex: overrides.washInvocationIndex ?? null,
    schemaFingerprint: overrides.schemaFingerprint ?? {
      cli_version: null,
      observed_record_types: [],
    },
    logicalTurns: overrides.logicalTurns ?? [],
  };
}
