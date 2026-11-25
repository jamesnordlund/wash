import type { ParsedTranscript } from "../transcript-model/index.js";

export const CLAUDE_SESSION_ADAPTER = {
  name: "claude-jsonl",
  compatibilityPolicy: "structural-fingerprint",
  testedVersions: ["2.1.220"],
} as const;

export interface AdapterRecognition {
  recognized: boolean;
  reasons: string[];
  detectedVersion: string | null;
}

export function isTestedClaudeVersion(version: string | null): boolean {
  return (
    version !== null && CLAUDE_SESSION_ADAPTER.testedVersions.some((tested) => tested === version)
  );
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function nonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version);
}

function validContent(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (!Array.isArray(value)) return false;
  return value.every((block) => {
    const b = object(block);
    return b !== null && nonemptyString(b.type);
  });
}

function shapeErrors(parsed: unknown, index: number): string[] {
  const p = object(parsed);
  if (!p) return [`record ${index} is not an object`];
  const errors: string[] = [];
  const type = p.type;
  if (!nonemptyString(type)) errors.push(`record ${index} lacks type`);
  if (!nonemptyString(p.sessionId)) errors.push(`record ${index} lacks sessionId`);

  if (type === "user" || type === "assistant") {
    if (!nonemptyString(p.uuid)) errors.push(`record ${index} lacks uuid`);
    if (!(p.parentUuid === null || typeof p.parentUuid === "string")) {
      errors.push(`record ${index} has invalid parentUuid`);
    }
    if (!nonemptyString(p.version)) errors.push(`record ${index} lacks version`);
    const message = object(p.message);
    if (!message) {
      errors.push(`record ${index} lacks message object`);
    } else {
      if (message.role !== type) errors.push(`record ${index} message role/type mismatch`);
      if (!validContent(message.content))
        errors.push(`record ${index} has invalid message content`);
    }
  }
  if (type === "last-prompt") {
    if (!nonemptyString(p.leafUuid)) {
      errors.push(`record ${index} last-prompt lacks leafUuid`);
    }
    if (!nonemptyString(p.lastPrompt)) {
      errors.push(`record ${index} last-prompt lacks lastPrompt`);
    }
  }
  if (type === "queue-operation") {
    if (!nonemptyString(p.operation)) {
      errors.push(`record ${index} queue-operation lacks operation`);
    }
    if (!nonemptyString(p.timestamp)) {
      errors.push(`record ${index} queue-operation lacks timestamp`);
    }
  }
  return errors;
}

/**
 * Conservative fingerprint recognition for the private JSONL format. This is
 * intentionally stricter than the tolerant analyzer parser: surgery is allowed
 * only when every source line parses, every type is pinned, message identities
 * are unique, and a native external-user record can serve as the tail template.
 */
export function recognizeClaudeSession(transcript: ParsedTranscript): AdapterRecognition {
  const reasons: string[] = [];
  if (transcript.records.length === 0) reasons.push("session contains no records");
  if (transcript.records.some((record) => record.parsed === null)) {
    reasons.push("one or more JSONL records do not parse");
  }
  if (transcript.records.some((record) => record.type === "unknown")) {
    reasons.push("one or more source record types are not recognized by this adapter");
  }
  for (const record of transcript.records) {
    reasons.push(...shapeErrors(record.parsed, record.index));
    if (record.sessionId !== null && !record.raw.includes(`"sessionId":"${record.sessionId}"`)) {
      reasons.push(`record ${record.index} is not byte-rewrite compatible for sessionId`);
    }
    if (record.type === "last-prompt" && !/("leafUuid":")[^"]*(")/.test(record.raw)) {
      reasons.push(`record ${record.index} is not byte-rewrite compatible for leafUuid`);
    }
  }

  const versions = new Set(
    transcript.records.flatMap((record) => {
      const parsed = object(record.parsed);
      return parsed && nonemptyString(parsed.version) ? [parsed.version] : [];
    }),
  );
  const detectedVersion = versions.size === 1 ? ([...versions][0] ?? null) : null;
  if (versions.size !== 1) reasons.push("records do not share exactly one Claude Code version");
  if (detectedVersion !== null && !validVersion(detectedVersion)) {
    reasons.push(`Claude Code version ${detectedVersion} is not a valid semantic version`);
  }

  const uuids = transcript.records.flatMap((record) => (record.uuid ? [record.uuid] : []));
  if (new Set(uuids).size !== uuids.length) reasons.push("record UUIDs are not unique");
  const seen = new Set<string>();
  for (const record of transcript.records) {
    if (record.parentUuid && !seen.has(record.parentUuid)) {
      reasons.push(`record ${record.index} parentUuid does not reference a prior record`);
    }
    if (record.uuid) seen.add(record.uuid);
  }
  if (transcript.records.filter((record) => record.type === "last-prompt").length > 1) {
    reasons.push("session has multiple last-prompt records");
  }
  const externalUser = transcript.records.some(
    (record) =>
      record.type === "user" &&
      record.isMessage &&
      record.toolResultIds.length === 0 &&
      record.parsed !== null &&
      typeof record.parsed === "object",
  );
  if (!externalUser) reasons.push("no native external user record is available as a template");
  return {
    recognized: reasons.length === 0,
    reasons: [...new Set(reasons)],
    detectedVersion,
  };
}
