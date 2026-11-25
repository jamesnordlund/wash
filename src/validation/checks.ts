import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { lintForbiddenPhrases } from "../replacement-tail/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";

export interface CheckResult {
  id: string;
  ok: boolean;
  detail: string;
}

/**
 * Minimal, self-contained record view derived from raw JSONL lines. The
 * validation gate re-derives structure from bytes independently of the parser it
 * is validating (it must not trust the same code path that produced the clone).
 */
interface ValRecord {
  index: number;
  raw: string;
  type: string | null;
  uuid: string | null;
  parentUuid: string | null;
  sessionId: string | null;
  isMessage: boolean;
  toolUseIds: string[];
  toolResultIds: string[];
  leafUuid: string | null;
  parseOk: boolean;
  parsed: Record<string, unknown>;
}

function str(o: Record<string, unknown>, k: string): string | null {
  const v = o[k];
  return typeof v === "string" ? v : null;
}

function readLines(text: string): ValRecord[] {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((raw, index) => {
    let parsed: Record<string, unknown> = {};
    let parseOk = true;
    try {
      const p = JSON.parse(raw);
      if (p !== null && typeof p === "object") parsed = p as Record<string, unknown>;
    } catch {
      parseOk = false;
    }
    const type = str(parsed, "type");
    const message = parsed["message"];
    const content =
      message !== null && typeof message === "object"
        ? (message as Record<string, unknown>)["content"]
        : undefined;
    const toolUseIds: string[] = [];
    const toolResultIds: string[] = [];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block !== null && typeof block === "object") {
          const b = block as Record<string, unknown>;
          if (b["type"] === "tool_use" && typeof b["id"] === "string") {
            toolUseIds.push(b["id"]);
          }
          if (b["type"] === "tool_result" && typeof b["tool_use_id"] === "string") {
            toolResultIds.push(b["tool_use_id"] as string);
          }
        }
      }
    }
    return {
      index,
      raw,
      type,
      uuid: str(parsed, "uuid"),
      parentUuid: str(parsed, "parentUuid"),
      sessionId: str(parsed, "sessionId"),
      isMessage: type === "user" || type === "assistant",
      toolUseIds,
      toolResultIds,
      leafUuid: str(parsed, "leafUuid"),
      parseOk,
      parsed,
    };
  });
}

export function checkJsonlSyntax(cloneText: string): CheckResult {
  const invalid = readLines(cloneText).filter((record) => !record.parseOk);
  return invalid.length === 0
    ? { id: "jsonl-syntax", ok: true, detail: "every JSONL line parses" }
    : {
        id: "jsonl-syntax",
        ok: false,
        detail: `unparseable JSONL line(s): ${invalid.map((record) => record.index).join(", ")}`,
      };
}

/** SHA-256 of a file's bytes (original-unmodified guard). */
export async function hashFile(path: string): Promise<string> {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Neutralize the two fields the clone writer is permitted to rewrite (sessionId
 * and a preserved last-prompt's leafUuid) so a byte-compare of the prefix ignores
 * exactly those documented exceptions and nothing else.
 */
function neutralize(raw: string): string {
  return raw
    .replace(/("sessionId":")[^"]*(")/g, "$1@$2")
    .replace(/("leafUuid":")[^"]*(")/g, "$1@$2");
}

export function checkPrefixPreserved(
  cloneText: string,
  sourceText: string,
  preserveThroughIndex: number,
): CheckResult {
  const clone = readLines(cloneText);
  const source = readLines(sourceText);
  for (let i = 0; i <= preserveThroughIndex; i++) {
    const cloneRaw = clone[i]?.raw;
    const sourceRaw = source[i]?.raw;
    if (cloneRaw === undefined || sourceRaw === undefined) {
      return {
        id: "prefix-preserved",
        ok: false,
        detail: `prefix record ${i} missing from clone`,
      };
    }
    if (neutralize(cloneRaw) !== neutralize(sourceRaw)) {
      return {
        id: "prefix-preserved",
        ok: false,
        detail: `prefix record ${i} differs from source (beyond sessionId/leafUuid)`,
      };
    }
  }
  return { id: "prefix-preserved", ok: true, detail: "prefix byte-identical" };
}

export function checkToolPairConsistency(cloneText: string): CheckResult {
  const clone = readLines(cloneText);
  const uses = new Map<string, number[]>();
  const results = new Map<string, number[]>();
  for (const r of clone) {
    for (const id of r.toolUseIds) uses.set(id, [...(uses.get(id) ?? []), r.index]);
    for (const id of r.toolResultIds) {
      results.set(id, [...(results.get(id) ?? []), r.index]);
    }
  }
  const failures: string[] = [];
  for (const [id, positions] of uses) {
    if (positions.length !== 1) failures.push(`${id}: ${positions.length} tool_use records`);
    const answer = results.get(id) ?? [];
    if (answer.length !== 1) failures.push(`${id}: ${answer.length} tool_result records`);
    else if (answer[0]! <= positions[0]!) failures.push(`${id}: tool_result precedes tool_use`);
  }
  for (const [id, positions] of results) {
    if (!uses.has(id)) failures.push(`${id}: dangling tool_result at ${positions.join(",")}`);
  }
  return failures.length === 0
    ? { id: "tool-pair-consistency", ok: true, detail: "tool interactions ordered and one-to-one" }
    : {
        id: "tool-pair-consistency",
        ok: false,
        detail: failures.join("; "),
      };
}

export function checkOrdering(cloneText: string): CheckResult {
  const clone = readLines(cloneText);
  const seen = new Set<string>();
  for (let pos = 0; pos < clone.length; pos++) {
    const r = clone[pos]!;
    if (r.index !== pos) {
      return { id: "ordering", ok: false, detail: `non-monotonic index at ${r.index}` };
    }
    if (r.parentUuid !== null && r.parentUuid !== "" && !seen.has(r.parentUuid)) {
      return {
        id: "ordering",
        ok: false,
        detail: `record ${r.index} parentUuid ${r.parentUuid} does not reference a prior record`,
      };
    }
    if (r.uuid !== null) {
      if (seen.has(r.uuid)) {
        return {
          id: "ordering",
          ok: false,
          detail: `duplicate uuid ${r.uuid} at record ${r.index}`,
        };
      }
      seen.add(r.uuid);
    }
  }
  return { id: "ordering", ok: true, detail: "monotonic + chain-continuous" };
}

export function checkRemovedTailAbsent(
  cloneText: string,
  sourceText: string,
  removedIndices: number[],
): CheckResult {
  const source = readLines(sourceText);
  const leaked: string[] = [];
  const cloneHashes = new Set(
    readLines(cloneText).map((record) =>
      createHash("sha256").update(neutralize(record.raw)).digest("hex"),
    ),
  );
  for (const i of removedIndices) {
    const record = source[i];
    const uuid = record?.uuid;
    if (uuid !== null && uuid !== undefined && cloneText.includes(uuid)) {
      leaked.push(uuid);
    }
    if (
      record &&
      cloneHashes.has(createHash("sha256").update(neutralize(record.raw)).digest("hex"))
    ) {
      leaked.push(`record-hash:${i}`);
    }
  }
  return leaked.length === 0
    ? { id: "removed-tail-absent", ok: true, detail: "removed records absent" }
    : {
        id: "removed-tail-absent",
        ok: false,
        detail: `removed record uuid(s) present in clone: ${leaked.join(", ")}`,
      };
}

export function checkSessionIdentity(cloneText: string, expectedSessionId: string): CheckResult {
  const bad = readLines(cloneText).filter((record) => record.sessionId !== expectedSessionId);
  return bad.length === 0
    ? { id: "session-identity", ok: true, detail: "all records carry the clone session id" }
    : {
        id: "session-identity",
        ok: false,
        detail: `record(s) with missing/wrong sessionId: ${bad.map((record) => record.index).join(", ")}`,
      };
}

export function checkSchemaKnown(cloneText: string): CheckResult {
  const known = new Set([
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
  ]);
  const records = readLines(cloneText);
  const unknown = records.filter((record) => record.type === null || !known.has(record.type));
  if (unknown.length > 0) {
    return {
      id: "schema-known",
      ok: false,
      detail: `unknown candidate record type(s) at: ${unknown.map((record) => record.index).join(", ")}`,
    };
  }

  const failures: string[] = [];
  const versions = new Set<string>();
  const validContent = (value: unknown): boolean =>
    typeof value === "string" ||
    (Array.isArray(value) &&
      value.every((block) => {
        if (block === null || typeof block !== "object") return false;
        return typeof (block as { type?: unknown }).type === "string";
      }));
  for (const record of records) {
    const p = record.parsed;
    if (!record.sessionId) failures.push(`${record.index}: missing sessionId`);
    const version = p["version"];
    if (typeof version === "string") {
      versions.add(version);
    }
    if (record.type === "user" || record.type === "assistant") {
      if (!record.uuid) failures.push(`${record.index}: missing uuid`);
      if (!(p["parentUuid"] === null || typeof p["parentUuid"] === "string")) {
        failures.push(`${record.index}: invalid parentUuid`);
      }
      if (typeof version !== "string") failures.push(`${record.index}: missing version`);
      const message = p["message"];
      if (message === null || typeof message !== "object") {
        failures.push(`${record.index}: missing message object`);
      } else {
        const m = message as Record<string, unknown>;
        if (m["role"] !== record.type) failures.push(`${record.index}: role/type mismatch`);
        if (!validContent(m["content"])) failures.push(`${record.index}: invalid message content`);
      }
    }
    if (record.type === "last-prompt") {
      if (typeof p["leafUuid"] !== "string") {
        failures.push(`${record.index}: last-prompt missing leafUuid`);
      }
      if (typeof p["lastPrompt"] !== "string") {
        failures.push(`${record.index}: last-prompt missing lastPrompt`);
      }
    }
    if (record.type === "queue-operation") {
      if (typeof p["operation"] !== "string") {
        failures.push(`${record.index}: queue-operation missing operation`);
      }
      if (typeof p["timestamp"] !== "string") {
        failures.push(`${record.index}: queue-operation missing timestamp`);
      }
    }
  }
  if (versions.size !== 1) failures.push("records do not share one version");
  const version = versions.size === 1 ? [...versions][0] : null;
  const match = version ? /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version) : null;
  if (!match) failures.push(`invalid Claude Code version ${version ?? "unknown"}`);
  return failures.length === 0
    ? {
        id: "schema-known",
        ok: true,
        detail: `candidate matches the claude-jsonl structural schema (${version})`,
      }
    : { id: "schema-known", ok: false, detail: failures.join("; ") };
}

export function checkEffectiveLeaf(cloneText: string, expectedLeafUuid: string): CheckResult {
  const records = readLines(cloneText);
  const messages = records.filter((record) => record.isMessage && record.uuid !== null);
  const byUuid = new Map(messages.map((record) => [record.uuid as string, record]));
  const leaf = byUuid.get(expectedLeafUuid);
  if (!leaf) {
    return {
      id: "effective-leaf",
      ok: false,
      detail: `expected leaf ${expectedLeafUuid} is missing`,
    };
  }
  const children = messages.filter((record) => record.parentUuid === expectedLeafUuid);
  if (children.length > 0) {
    return {
      id: "effective-leaf",
      ok: false,
      detail: `expected leaf has ${children.length} child message(s)`,
    };
  }
  let cursor: ValRecord | undefined = leaf;
  const walked = new Set<string>();
  while (cursor?.uuid) {
    if (walked.has(cursor.uuid)) {
      return { id: "effective-leaf", ok: false, detail: "cycle in active message chain" };
    }
    walked.add(cursor.uuid);
    if (cursor.parentUuid === null || cursor.parentUuid === "") break;
    cursor = byUuid.get(cursor.parentUuid);
    if (!cursor) {
      return {
        id: "effective-leaf",
        ok: false,
        detail: "active leaf is not reachable from a root",
      };
    }
  }
  const lastPrompts = records.filter((record) => record.type === "last-prompt");
  if (lastPrompts.length > 1) {
    return { id: "effective-leaf", ok: false, detail: "multiple effective last-prompt records" };
  }
  if (lastPrompts.length === 1 && lastPrompts[0]!.leafUuid !== expectedLeafUuid) {
    return {
      id: "effective-leaf",
      ok: false,
      detail: "last-prompt does not point at the intended leaf",
    };
  }
  return { id: "effective-leaf", ok: true, detail: "intended leaf is reachable and terminal" };
}

export function checkManifestIntegrity(
  cloneText: string,
  sourceText: string,
  manifestText: string,
): CheckResult {
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(manifestText) as Record<string, unknown>;
  } catch {
    return { id: "manifest-integrity", ok: false, detail: "manifest is not valid JSON" };
  }
  const integrity = manifest["artifact_integrity"] as Record<string, unknown> | undefined;
  const cloneHash = createHash("sha256").update(cloneText).digest("hex");
  const sourceHash = createHash("sha256").update(sourceText).digest("hex");
  const ok =
    integrity?.["algorithm"] === "sha256" &&
    integrity?.["clone_sha256"] === cloneHash &&
    integrity?.["source_snapshot_sha256"] === sourceHash;
  return ok
    ? {
        id: "manifest-integrity",
        ok: true,
        detail: "manifest hashes bind source snapshot and clone",
      }
    : {
        id: "manifest-integrity",
        ok: false,
        detail: "manifest artifact hashes do not match bytes",
      };
}

export function checkReplacementPresent(
  cloneText: string,
  tail: ReplacementTail,
  expectedLeafUuid: string,
): CheckResult {
  const end = cloneText.endsWith("\n") ? cloneText.length - 1 : cloneText.length;
  const start = cloneText.lastIndexOf("\n", end - 1) + 1;
  const leaf = readLines(cloneText.slice(start, end))[0];
  const message = leaf?.parsed["message"];
  const present =
    leaf?.type === "user" &&
    leaf.uuid === expectedLeafUuid &&
    message !== null &&
    typeof message === "object" &&
    str(message as Record<string, unknown>, "role") === "user" &&
    str(message as Record<string, unknown>, "content") === tail.syntheticUserMessage;
  return present
    ? { id: "replacement-present", ok: true, detail: "approved user text matches the final leaf" }
    : {
        id: "replacement-present",
        ok: false,
        detail: "final record is not the expected user leaf with the approved text",
      };
}

export function checkNoForbiddenFraming(tail: ReplacementTail): CheckResult {
  const text = `${tail.syntheticUserMessage}\n${tail.syntheticAssistantMessage ?? ""}`;
  const lint = lintForbiddenPhrases(text);
  return lint.ok
    ? { id: "no-forbidden-framing", ok: true, detail: "no forbidden framing" }
    : {
        id: "no-forbidden-framing",
        ok: false,
        detail: `forbidden phrase(s): ${lint.hits.join(", ")}`,
      };
}

export function checkClaimProvenance(
  sourceText: string,
  tail: ReplacementTail,
  manifestText?: string,
): CheckResult {
  const sourceLines = sourceText.split("\n");
  if (sourceLines.at(-1) === "") sourceLines.pop();
  const ids = new Set<string>();
  const failures: string[] = [];
  for (const claim of tail.claims) {
    if (ids.has(claim.id)) failures.push(`${claim.id}: duplicate claim id`);
    ids.add(claim.id);
    if (!tail.syntheticUserMessage.includes(claim.text)) {
      failures.push(`${claim.id}: claim text is absent from replacement tail`);
    }
    if (claim.origin !== "transcript") {
      if (claim.evidence.length > 0)
        failures.push(`${claim.id}: user-owned claim carries transcript evidence`);
      continue;
    }
    if (claim.evidence.length === 0) failures.push(`${claim.id}: transcript claim lacks evidence`);
    for (const evidence of claim.evidence) {
      const raw = sourceLines[evidence.recordIndex];
      const actual = raw === undefined ? null : createHash("sha256").update(raw).digest("hex");
      if (actual !== evidence.sourceRecordSha256) {
        failures.push(`${claim.id}: evidence mismatch at record ${evidence.recordIndex}`);
      }
    }
  }
  if (manifestText !== undefined) {
    try {
      const manifest = JSON.parse(manifestText) as {
        evidence_backed_claims?: unknown;
        replacement_tail?: { claim_ids?: unknown };
      };
      const expected = tail.claims.map((claim) => ({
        id: claim.id,
        kind: claim.kind,
        text: claim.text,
        origin: claim.origin,
        evidence: claim.evidence.map((evidence) => ({
          record_index: evidence.recordIndex,
          source_record_sha256: evidence.sourceRecordSha256,
        })),
      }));
      if (JSON.stringify(manifest.evidence_backed_claims) !== JSON.stringify(expected)) {
        failures.push("manifest evidence_backed_claims do not match the active tail");
      }
      if (
        JSON.stringify(manifest.replacement_tail?.claim_ids) !==
        JSON.stringify(tail.claims.map((claim) => claim.id))
      ) {
        failures.push("manifest replacement_tail claim_ids do not match the active tail");
      }
    } catch {
      failures.push("manifest is unavailable for claim binding");
    }
  }
  return failures.length === 0
    ? { id: "claim-provenance", ok: true, detail: "active claims are source-bound or user-owned" }
    : { id: "claim-provenance", ok: false, detail: failures.join("; ") };
}

export async function checkCloneExists(clonePath: string): Promise<CheckResult> {
  return (await exists(clonePath))
    ? { id: "clone-exists", ok: true, detail: clonePath }
    : { id: "clone-exists", ok: false, detail: `clone not found: ${clonePath}` };
}

export async function checkManifestWritten(manifestPath: string): Promise<CheckResult> {
  return (await exists(manifestPath))
    ? { id: "manifest-written", ok: true, detail: manifestPath }
    : { id: "manifest-written", ok: false, detail: `manifest not found: ${manifestPath}` };
}

export async function checkOriginalUnmodified(
  originalPath: string | null,
  hashBefore: string | null,
  snapshotBytes?: Buffer,
): Promise<CheckResult> {
  if (originalPath === null || hashBefore === null) {
    return {
      id: "original-unmodified",
      ok: true,
      detail: "no original file to compare (export/stdin source)",
    };
  }
  if (snapshotBytes) {
    const current = await readFile(originalPath);
    const appendOnly =
      current.length >= snapshotBytes.length &&
      current.subarray(0, snapshotBytes.length).equals(snapshotBytes);
    return appendOnly
      ? {
          id: "original-unmodified",
          ok: true,
          detail:
            current.length === snapshotBytes.length
              ? "source equals immutable snapshot"
              : "source changed only by append; immutable snapshot remains an exact byte prefix",
        }
      : {
          id: "original-unmodified",
          ok: false,
          detail: "source changed non-append-only during wash",
        };
  }
  const hashAfter = await hashFile(originalPath);
  return hashAfter === hashBefore
    ? { id: "original-unmodified", ok: true, detail: "byte-hash unchanged" }
    : {
        id: "original-unmodified",
        ok: false,
        detail: "original session bytes changed during wash",
      };
}
