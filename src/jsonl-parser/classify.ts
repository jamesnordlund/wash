import type { RecordType } from "../transcript-model/index.js";

const PINNED_TYPES: ReadonlySet<string> = new Set<RecordType>([
  "user",
  "assistant",
  "mode",
  "permission-mode",
  "file-history-snapshot",
  "last-prompt",
  "system",
  "ai-title",
  "queue-operation",
  "attachment",
  "wash-provenance",
]);

export function classifyRecordType(parsed: unknown): RecordType {
  if (parsed === null || typeof parsed !== "object") {
    return "unknown";
  }
  const type = (parsed as { type?: unknown }).type;
  if (typeof type === "string" && PINNED_TYPES.has(type)) {
    return type as RecordType;
  }
  return "unknown";
}

interface MessageBlock {
  type?: unknown;
  id?: unknown;
  tool_use_id?: unknown;
}

function messageContentBlocks(parsed: unknown): MessageBlock[] {
  if (parsed === null || typeof parsed !== "object") {
    return [];
  }
  const message = (parsed as { message?: unknown }).message;
  if (message === null || typeof message !== "object") {
    return [];
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return [];
  }
  return content as MessageBlock[];
}

export function extractToolUseIds(parsed: unknown): string[] {
  const ids: string[] = [];
  for (const block of messageContentBlocks(parsed)) {
    if (block.type === "tool_use" && typeof block.id === "string") {
      ids.push(block.id);
    }
  }
  return ids;
}

export function extractToolResultIds(parsed: unknown): string[] {
  const ids: string[] = [];
  for (const block of messageContentBlocks(parsed)) {
    if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
      ids.push(block.tool_use_id);
    }
  }
  return ids;
}

export function detectCompaction(parsed: unknown): boolean {
  if (parsed === null || typeof parsed !== "object") {
    return false;
  }
  const p = parsed as { type?: unknown; subtype?: unknown; isCompactSummary?: unknown };
  return (
    p.isCompactSummary === true ||
    p.type === "summary" ||
    p.subtype === "compact_boundary"
  );
}

export function detectSlashCommandActivity(parsed: unknown): boolean {
  if (parsed === null || typeof parsed !== "object") {
    return false;
  }
  const p = parsed as { type?: unknown; subtype?: unknown };
  return p.type === "system" && p.subtype === "local_command";
}

function userMessageText(parsed: unknown): string | null {
  if (parsed === null || typeof parsed !== "object") {
    return null;
  }
  const message = (parsed as { message?: unknown }).message;
  if (message === null || typeof message !== "object") {
    return null;
  }
  const content = (message as { content?: unknown }).content;
  return typeof content === "string" ? content : null;
}

function namesWash(text: string): boolean {
  return /(^|\s)\/wash(\b|$)/i.test(text) || /\bwash\b/i.test(text);
}

/** A record that marks the /wash invocation itself (excluded from every clone). */
export function isWashMarker(parsed: unknown, type: RecordType): boolean {
  if (detectSlashCommandActivity(parsed)) {
    const command = (parsed as { command?: unknown }).command;
    const commandName = (parsed as { commandName?: unknown }).commandName;
    if (typeof command === "string" && namesWash(command)) return true;
    if (typeof commandName === "string" && namesWash(commandName)) return true;
    // A local_command system record without a name still names activity; if its
    // content mentions wash, treat as a marker.
    const content = (parsed as { content?: unknown }).content;
    if (typeof content === "string" && namesWash(content)) return true;
    return false;
  }
  if (type === "user") {
    const text = userMessageText(parsed);
    if (text !== null && /^\s*\/wash(\b|$)/i.test(text)) {
      return true;
    }
  }
  return false;
}
