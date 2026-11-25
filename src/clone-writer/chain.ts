import type { Clock, UuidGen } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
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
    (_m, pre: string, _old: string, post: string) => `${pre}${newLeafUuid}${post}`,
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
  transcript: ParsedTranscript,
  uuid: string,
  parentUuid: string | null,
  sessionId: string,
  timestamp: string,
  content: string,
): string {
  const template = [...transcript.records]
    .reverse()
    .find(
      (record) =>
        record.type === "user" &&
        record.isMessage &&
        record.toolResultIds.length === 0 &&
        record.parsed !== null &&
        typeof record.parsed === "object",
    );
  if (!template) {
    throw new Error("claude-session-adapter: no native external user record template");
  }
  const native: Record<string, unknown> = {
    ...(template.parsed as Record<string, unknown>),
    type: "user",
    uuid,
    parentUuid,
    sessionId,
    timestamp,
    userType: "external",
    isSidechain: false,
    message: { role: "user", content },
  };
  delete native["toolUseResult"];
  delete native["parent_tool_use_id"];
  delete native["isCompactSummary"];
  delete native["compactMetadata"];
  return JSON.stringify(native);
}

/**
 * Build the clone body: byte-exact preserved prefix (sessionId rewritten, any
 * preserved `last-prompt` leafUuid reconciled) plus fresh-UUID synthetic records
 * chained onto the last preserved record. Pure — no I/O.
 *
 * Chain integrity: the corrective user's parentUuid equals the last preserved
 * message UUID. A preserved `last-prompt` is reconciled in place; the adapter
 * never invents one. The legal cut guarantees no split tool pair.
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
  const parentOfFirstSynthetic =
    [...records.slice(0, preserveThroughIndex + 1)]
      .reverse()
      .find((record) => record.isMessage && record.uuid !== null)?.uuid ?? null;
  const timestamp = clock.now().toISOString();

  const synthetic: SyntheticRecord[] = [];

  const userUuid = uuid.next();
  synthetic.push({
    uuid: userUuid,
    raw: buildUserRecord(
      transcript,
      userUuid,
      parentOfFirstSynthetic,
      newSessionId,
      timestamp,
      tail.syntheticUserMessage,
    ),
  });

  const finalLeafUuid = userUuid;

  const preserved: PreservedLine[] = [];
  for (let i = 0; i <= preserveThroughIndex; i++) {
    const rec = records[i];
    if (!rec) throw new Error(`preserve boundary ${preserveThroughIndex} exceeds transcript`);
    let raw = rewriteSessionId(rec.raw, rec.sessionId, newSessionId);
    if (rec.type === "last-prompt") {
      raw = rewriteLeafUuid(raw, finalLeafUuid);
    }
    preserved.push({ index: i, raw });
  }

  return { preserved, synthetic, finalLeafUuid };
}
