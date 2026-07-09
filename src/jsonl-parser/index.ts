import type { Logger } from "../core/index.js";
import type {
  ParsedTranscript,
  RecordType,
  TranscriptRecord,
} from "../transcript-model/index.js";
import {
  buildLogicalTurns,
  buildSidechainSpans,
  buildToolPairs,
} from "../transcript-model/index.js";
import {
  classifyRecordType,
  detectCompaction,
  detectSlashCommandActivity,
  extractToolResultIds,
  extractToolUseIds,
  isWashMarker,
} from "./classify.js";
import { parseExportText } from "./export.js";

export interface ParserDeps {
  logger: Logger;
}

function isMessageType(type: RecordType): boolean {
  return type === "user" || type === "assistant";
}

function fieldString(parsed: unknown, key: string): string | null {
  if (parsed === null || typeof parsed !== "object") {
    return null;
  }
  const value = (parsed as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

function fieldBool(parsed: unknown, key: string): boolean {
  if (parsed === null || typeof parsed !== "object") {
    return false;
  }
  return (parsed as Record<string, unknown>)[key] === true;
}

/**
 * Split into raw lines, retaining exact bytes (including trailing CR from CRLF).
 * A trailing newline yields no final empty record.
 */
function splitRawLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function findWashInvocationIndex(
  records: TranscriptRecord[],
  markers: Set<number>,
): number | null {
  let wi: number | null = null;
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].isMessage && !markers.has(i)) {
      break;
    }
    if (markers.has(i)) {
      wi = i;
    }
  }
  return wi;
}

export function parseJsonl(text: string, deps: ParserDeps): ParsedTranscript {
  const rawLines = splitRawLines(text);
  const records: TranscriptRecord[] = [];
  const observed = new Set<string>();
  const compactionIndices: number[] = [];
  const washMarkers = new Set<number>();
  let cliVersion: string | null = null;

  rawLines.forEach((raw, index) => {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      deps.logger.warn(`jsonl-parser: unparseable line at index ${index}`);
      parsed = null;
    }

    const type = classifyRecordType(parsed);
    observed.add(type);

    if (cliVersion === null) {
      cliVersion = fieldString(parsed, "version");
    }

    const isMessage = isMessageType(type);
    const isCompaction = detectCompaction(parsed);
    if (isCompaction) {
      compactionIndices.push(index);
    }
    if (isWashMarker(parsed, type)) {
      washMarkers.add(index);
    }

    records.push({
      index,
      type,
      raw,
      uuid: fieldString(parsed, "uuid"),
      parentUuid: fieldString(parsed, "parentUuid"),
      sessionId: fieldString(parsed, "sessionId"),
      isSidechain: fieldBool(parsed, "isSidechain"),
      isMessage,
      isMeta: !isMessage,
      isCompaction,
      isSlashCommandActivity: detectSlashCommandActivity(parsed),
      toolUseIds: extractToolUseIds(parsed),
      toolResultIds: extractToolResultIds(parsed),
      parsed,
    });
  });

  return {
    records,
    toolPairs: buildToolPairs(records),
    sidechainSpans: buildSidechainSpans(records),
    compactionIndices,
    washInvocationIndex: findWashInvocationIndex(records, washMarkers),
    schemaFingerprint: {
      cli_version: cliVersion,
      observed_record_types: [...observed],
    },
    logicalTurns: buildLogicalTurns(records),
  };
}

export function parseExport(text: string, _deps: ParserDeps): ParsedTranscript {
  return parseExportText(text);
}

export function parseStdin(text: string, deps: ParserDeps): ParsedTranscript {
  return parseExport(text, deps);
}
