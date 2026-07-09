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
    try {
      const p = JSON.parse(raw);
      if (p !== null && typeof p === "object") parsed = p as Record<string, unknown>;
    } catch {
      /* unparseable line: retained, no structure */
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
    };
  });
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
  const useIds = new Set(clone.flatMap((r) => r.toolUseIds));
  const dangling: string[] = [];
  for (const r of clone) {
    for (const id of r.toolResultIds) {
      if (!useIds.has(id)) dangling.push(id);
    }
  }
  return dangling.length === 0
    ? { id: "tool-pair-consistency", ok: true, detail: "no dangling tool_result" }
    : {
        id: "tool-pair-consistency",
        ok: false,
        detail: `dangling tool_result(s): ${dangling.join(", ")}`,
      };
}

export function checkOrdering(cloneText: string): CheckResult {
  const clone = readLines(cloneText);
  const seen = new Set<string>();
  for (let pos = 0; pos < clone.length; pos++) {
    const r = clone[pos];
    if (r.index !== pos) {
      return { id: "ordering", ok: false, detail: `non-monotonic index at ${r.index}` };
    }
    if (r.isMessage && r.parentUuid !== null && !seen.has(r.parentUuid)) {
      return {
        id: "ordering",
        ok: false,
        detail: `record ${r.index} parentUuid ${r.parentUuid} does not reference a prior record`,
      };
    }
    if (r.uuid !== null) seen.add(r.uuid);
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
  for (const i of removedIndices) {
    const uuid = source[i]?.uuid;
    if (uuid !== null && uuid !== undefined && cloneText.includes(uuid)) {
      leaked.push(uuid);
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

export function checkReplacementPresent(
  cloneText: string,
  tail: ReplacementTail,
): CheckResult {
  const present =
    cloneText.includes(JSON.stringify(tail.syntheticUserMessage).slice(1, -1)) ||
    cloneText.includes(tail.syntheticUserMessage);
  return present
    ? { id: "replacement-present", ok: true, detail: "synthetic tail present" }
    : { id: "replacement-present", ok: false, detail: "synthetic tail missing from clone" };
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
): Promise<CheckResult> {
  if (originalPath === null || hashBefore === null) {
    return {
      id: "original-unmodified",
      ok: true,
      detail: "no original file to compare (export/stdin source)",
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
