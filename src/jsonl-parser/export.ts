import type { ParsedTranscript, TranscriptRecord } from "../transcript-model/index.js";
import {
  buildLogicalTurns,
  buildSidechainSpans,
  buildToolPairs,
} from "../transcript-model/index.js";

const SPEAKER_RE = /^(user|assistant|human|ai)\s*:\s*(.*)$/i;
const CORRECTION_RE =
  /\b(no,|that'?s wrong|not what|undo|revert|stop|actually|you misunderstood|don'?t)\b/i;

interface Block {
  role: "user" | "assistant";
  text: string;
}

function normalizeRole(label: string): "user" | "assistant" {
  const l = label.toLowerCase();
  return l === "assistant" || l === "ai" ? "assistant" : "user";
}

function splitBlocks(text: string): Block[] {
  const lines = text.split(/\r?\n/);
  const blocks: Block[] = [];
  let current: Block | null = null;
  for (const line of lines) {
    const match = SPEAKER_RE.exec(line);
    if (match) {
      if (current) {
        current.text = current.text.replace(/\n+$/, "");
        blocks.push(current);
      }
      current = { role: normalizeRole(match[1] ?? "user"), text: match[2] ?? "" };
    } else if (current) {
      current.text += `\n${line}`;
    }
  }
  if (current) {
    current.text = current.text.replace(/\n+$/, "");
    blocks.push(current);
  }
  return blocks;
}

export function parseExportText(text: string): ParsedTranscript {
  const blocks = splitBlocks(text);
  const observed = new Set<string>();
  const records: TranscriptRecord[] = blocks.map((block, index) => {
    observed.add(block.role);
    return {
      index,
      type: block.role,
      raw: `${block.role}: ${block.text}`,
      uuid: `export-${index}`,
      parentUuid: index === 0 ? null : `export-${index - 1}`,
      sessionId: null,
      isSidechain: false,
      isMessage: true,
      isMeta: false,
      isCompaction: false,
      isSlashCommandActivity: false,
      toolUseIds: [],
      toolResultIds: [],
      parsed: {
        role: block.role,
        text: block.text,
        isCorrection: block.role === "user" && CORRECTION_RE.test(block.text),
      },
    };
  });

  return {
    records,
    toolPairs: buildToolPairs(records),
    sidechainSpans: buildSidechainSpans(records),
    compactionIndices: [],
    washInvocationIndex: null,
    schemaFingerprint: {
      cli_version: null,
      observed_record_types: [...observed],
    },
    logicalTurns: buildLogicalTurns(records),
  };
}
