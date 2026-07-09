import type { Clock, UuidGen } from "../core/index.js";
import type {
  ParsedTranscript,
  TranscriptRecord,
} from "../transcript-model/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";

/**
 * Byte-exact rewrite of the `sessionId` field value inside a record's raw line.
 * Only the exact `"sessionId":"<old>"` token is replaced; every other byte
 * (including CRLF and multibyte UTF-8) is preserved. Records whose sessionId is
 * null (or absent) are returned unchanged.
 */
export function rewriteSessionId(
  raw: string,
  oldSessionId: string | null,
  newSessionId: string,
): string {
  if (oldSessionId === null) return raw;
  const token = `"sessionId":"${oldSessionId}"`;
  if (!raw.includes(token)) return raw;
  return raw.split(token).join(`"sessionId":"${newSessionId}"`);
}

/**
 * Byte-exact rewrite of a `last-prompt` record's `leafUuid` field so it points at
 * the final synthetic record rather than a removed (truncated) message.
 */
function rewriteLeafUuid(raw: string, newLeafUuid: string): string {
  return raw.replace(
    /("leafUuid":")([^"]*)(")/,
    (_m, pre: string, _old: string, post: string) =>
      `${pre}${newLeafUuid}${post}`,
  );
}

export interface SyntheticRecord {
  uuid: string;
  raw: string;
}

export interface PreservedLine {
  index: number;
  raw: string;
}

export interface ChainResult {
  preserved: PreservedLine[];
  synthetic: SyntheticRecord[];
  finalLeafUuid: string;
}

function buildUserRecord(
  uuid: string,
  parentUuid: string,
  sessionId: string,
  timestamp: string,
  content: string,
): string {
  return JSON.stringify({
    type: "user",
    uuid,
    parentUuid,
    sessionId,
    version: "wash",
    timestamp,
    userType: "external",
    isSidechain: false,
    isMeta: false,
    message: { role: "user", content },
  });
}

function buildAssistantRecord(
  uuid: string,
  parentUuid: string,
  sessionId: string,
  timestamp: string,
  text: string,
): string {
  return JSON.stringify({
    type: "assistant",
    uuid,
    parentUuid,
    sessionId,
    version: "wash",
    timestamp,
    isSidechain: false,
    message: {
      role: "assistant",
      id: `msg-${uuid}`,
      model: "wash-synthetic",
      content: [{ type: "text", text }],
    },
  });
}

function buildLastPromptRecord(
  sessionId: string,
  leafUuid: string,
): string {
  return JSON.stringify({
    type: "last-prompt",
    sessionId,
    leafUuid,
  });
}

/**
 * Build the sidecar provenance META record.
 * It is NOT a conversation message: no `uuid`/`parentUuid` in the chain, no
 * `message`. `sessionId` is the clone's new id (rewritten like every record);
 * `sourceSessionId` is the original session's id. It carries no failure-framing
 * text — every field is structural (`washClone`) or an opaque id.
 */
export function buildProvenanceRecord(
  newSessionId: string,
  sourceSessionId: string | null,
  createdAt: string,
  schemaFingerprint: ParsedTranscript["schemaFingerprint"],
): string {
  return JSON.stringify({
    type: "wash-provenance",
    washClone: true,
    sourceSessionId,
    createdAt,
    sessionId: newSessionId,
    schemaFingerprint,
  });
}

/**
 * Build the clone body: byte-exact preserved prefix (sessionId rewritten, any
 * preserved `last-prompt` leafUuid reconciled) plus fresh-UUID synthetic records
 * chained onto the last preserved record. Pure — no I/O.
 *
 * Chain integrity: the first synthetic record's parentUuid
 * equals the last preserved record's uuid; each subsequent synthetic record
 * chains to the previous synthetic record. `last-prompt.leafUuid` is set to the
 * final synthetic uuid (a preserved last-prompt is reconciled in place; if none
 * exists, a fresh one is appended). The legal cut guarantees no split tool pair,
 * so no dangling tool_result is possible.
 */
export function chainSyntheticRecords(
  transcript: ParsedTranscript,
  preserveThroughIndex: number,
  tail: ReplacementTail,
  newSessionId: string,
  uuid: UuidGen,
  clock: Clock,
): ChainResult {
  const records = transcript.records;
  const lastPreserved: TranscriptRecord = records[preserveThroughIndex];
  const parentOfFirstSynthetic = lastPreserved.uuid ?? "";
  const timestamp = clock.now().toISOString();

  const synthetic: SyntheticRecord[] = [];

  const userUuid = uuid.next();
  synthetic.push({
    uuid: userUuid,
    raw: buildUserRecord(
      userUuid,
      parentOfFirstSynthetic,
      newSessionId,
      timestamp,
      tail.syntheticUserMessage,
    ),
  });

  let lastUuid = userUuid;
  if (tail.syntheticAssistantMessage !== null) {
    const asstUuid = uuid.next();
    synthetic.push({
      uuid: asstUuid,
      raw: buildAssistantRecord(
        asstUuid,
        userUuid,
        newSessionId,
        timestamp,
        tail.syntheticAssistantMessage,
      ),
    });
    lastUuid = asstUuid;
  }

  const finalLeafUuid = lastUuid;

  let sawLastPrompt = false;
  const preserved: PreservedLine[] = [];
  for (let i = 0; i <= preserveThroughIndex; i++) {
    const rec = records[i];
    let raw = rewriteSessionId(rec.raw, rec.sessionId, newSessionId);
    if (rec.type === "last-prompt") {
      raw = rewriteLeafUuid(raw, finalLeafUuid);
      sawLastPrompt = true;
    }
    preserved.push({ index: i, raw });
  }

  if (!sawLastPrompt) {
    synthetic.push({
      uuid: finalLeafUuid,
      raw: buildLastPromptRecord(newSessionId, finalLeafUuid),
    });
  }

  // Provenance sidecar — emitted LAST, strictly after finalLeafUuid and the
  // last-prompt reconciliation, so it never becomes the resume leaf (placement is
  // load-bearing). It carries no chain uuid/parentUuid.
  const sourceSessionId =
    records.find((r) => r.sessionId !== null)?.sessionId ?? null;
  synthetic.push({
    uuid: "",
    raw: buildProvenanceRecord(
      newSessionId,
      sourceSessionId,
      timestamp,
      transcript.schemaFingerprint,
    ),
  });

  return { preserved, synthetic, finalLeafUuid };
}
