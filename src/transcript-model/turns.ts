import { UsageError } from "../core/index.js";
import type {
  LogicalTurn,
  ParsedTranscript,
  SidechainSpan,
  ToolPair,
  TranscriptRecord,
} from "./types.js";

export function buildToolPairs(records: TranscriptRecord[]): ToolPair[] {
  const pairs: ToolPair[] = [];
  for (const rec of records) {
    if (rec.type !== "assistant") {
      continue;
    }
    for (const toolUseId of rec.toolUseIds) {
      const answer = records.find(
        (r) =>
          r.index > rec.index &&
          r.type === "user" &&
          r.toolResultIds.includes(toolUseId),
      );
      if (answer) {
        pairs.push({
          assistantIndex: rec.index,
          userIndex: answer.index,
          toolUseId,
        });
      }
    }
  }
  return pairs;
}

export function buildSidechainSpans(
  records: TranscriptRecord[],
): SidechainSpan[] {
  const spans: SidechainSpan[] = [];
  let start: number | null = null;
  for (const rec of records) {
    if (rec.isSidechain) {
      if (start === null) {
        start = rec.index;
      }
    } else if (start !== null) {
      spans.push({ startIndex: start, endIndex: rec.index });
      start = null;
    }
  }
  if (start !== null) {
    spans.push({ startIndex: start, endIndex: records.length });
  }
  return spans;
}

export function buildLogicalTurns(records: TranscriptRecord[]): LogicalTurn[] {
  const turns: LogicalTurn[] = [];
  let turnNumber = 0;
  for (const rec of records) {
    const startsTurn = rec.type === "user" && rec.isMessage;
    if (startsTurn) {
      turnNumber += 1;
      turns.push({
        turnNumber,
        startIndex: rec.index,
        endIndex: rec.index,
      });
    } else if (turns.length > 0) {
      turns[turns.length - 1].endIndex = rec.index;
    }
  }
  return turns;
}

export function turnToRecordBoundary(
  t: ParsedTranscript,
  turnN: number,
): number {
  const count = t.logicalTurns.length;
  if (turnN < 1 || turnN > count) {
    throw new UsageError(
      `--turn ${turnN} out of range: transcript has ${count} logical turn${count === 1 ? "" : "s"}`,
    );
  }
  return t.logicalTurns[turnN - 1].endIndex;
}
