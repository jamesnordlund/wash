import { createHash } from "node:crypto";
import {
  isLegalCutPoint,
  type LogicalTurn,
  type ParsedTranscript,
  type TranscriptRecord,
} from "../transcript-model/index.js";

export interface AnalysisRecord {
  readonly index: number;
  readonly role: "user" | "assistant" | "tool" | "context";
  readonly text: string;
  readonly evidenceSha256: string;
  /** Unchanged, single text span attested by the native adapter; not general projected text. */
  readonly directText?: string;
  /** Projection hid or replaced potentially relevant source material. */
  readonly projectionGap?: boolean;
  /** Native failure metadata overrides success-looking tool output. */
  readonly toolFailed?: boolean;
  /** Whole, directly authored user text eligible to confirm a direction. */
  readonly confirmationText?: string;
  /** Claude-only compatibility inputs for existing diagnostics and scoring. */
  readonly label?: string;
  readonly boundaryText?: string;
  readonly legacyUserEnvelope?: "message" | "other";
}

export interface AnalysisView {
  /** Dense, zero-based indices in snapshot order; native entries need not have numeric IDs. */
  readonly records: readonly AnalysisRecord[];
  /** Inclusive cut positions, mapped to the source's native IDs by its adapter. */
  readonly legalCuts: readonly { index: number; id: string }[];
  readonly logicalTurns: readonly LogicalTurn[];
  readonly compactionIndices: readonly number[];
  readonly washInvocationIndex: number | null;
}

function messageOf(record: TranscriptRecord): { role?: unknown; content?: unknown } | undefined {
  const parsed = record.parsed as { message?: unknown } | null;
  const message = parsed?.message;
  return message && typeof message === "object" ? message : undefined;
}

/** Claude's existing analyzer text projection (different from boundary hint/token text). */
export function recordText(record: TranscriptRecord): string {
  const message = messageOf(record);
  const content = message
    ? message.content
    : (record.parsed as { content?: unknown } | null)?.content;
  if (typeof content === "string") return content;
  if (!message || !Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (block === null || typeof block !== "object") return [];
      if (block.type === "text" && typeof block.text === "string") return [block.text];
      if (block.type === "tool_result" && typeof block.content === "string") return [block.content];
      return [];
    })
    .join("\n");
}

function boundaryText(record: TranscriptRecord): string {
  const message = messageOf(record);
  const content = message
    ? message.content
    : (record.parsed as { content?: unknown } | null)?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (block === null || typeof block !== "object") return "";
      if (typeof block.text === "string") return block.text;
      return typeof block.content === "string" ? block.content : "";
    })
    .join("\n");
}

function confirmationText(record: TranscriptRecord): string | undefined {
  if (
    record.type !== "user" ||
    record.isMeta ||
    record.isSidechain ||
    record.isCompaction ||
    record.isSlashCommandActivity ||
    record.toolResultIds.length > 0
  )
    return undefined;
  const message = messageOf(record);
  if (message?.role !== "user") return undefined;
  const { content } = message;
  const text =
    Array.isArray(content) && content.length === 1 && content[0]?.type === "text"
      ? content[0].text
      : content;
  return typeof text === "string" ? text : undefined;
}

export function claudeAnalysisRecords(transcript: ParsedTranscript): AnalysisRecord[] {
  return transcript.records.map((record) => {
    const user = record.type === "user";
    const { raw } = record;
    return {
      index: record.index,
      role:
        record.type === "assistant"
          ? "assistant"
          : user && record.toolResultIds.length > 0
            ? "tool"
            : user && record.isMessage
              ? "user"
              : "context",
      label: record.type,
      text: recordText(record),
      get boundaryText() {
        return boundaryText(record);
      },
      get evidenceSha256() {
        return createHash("sha256").update(raw).digest("hex");
      },
      ...(user && (!record.isMessage || record.toolResultIds.length > 0)
        ? { legacyUserEnvelope: record.isMessage ? "message" : "other" }
        : {}),
      get confirmationText() {
        return confirmationText(record);
      },
    };
  });
}

export function claudeAnalysisView(transcript: ParsedTranscript): AnalysisView {
  return {
    records: claudeAnalysisRecords(transcript),
    get legalCuts() {
      return transcript.records.flatMap((record, index) =>
        isLegalCutPoint(transcript, index) ? [{ index, id: record.uuid ?? String(index) }] : [],
      );
    },
    logicalTurns: transcript.logicalTurns,
    compactionIndices: transcript.compactionIndices,
    washInvocationIndex: transcript.washInvocationIndex,
  };
}
