import { readFile } from "node:fs/promises";
import type { ReplacementTail } from "../replacement-tail/index.js";
import {
  checkCloneExists,
  checkManifestWritten,
  checkNoForbiddenFraming,
  checkOrdering,
  checkOriginalUnmodified,
  checkPrefixPreserved,
  checkRemovedTailAbsent,
  checkReplacementPresent,
  checkToolPairConsistency,
} from "./checks.js";
import type { CheckResult as RawCheckResult } from "./checks.js";

export { writeErrorReport } from "./error-report.js";
export { hashFile } from "./checks.js";

export type CheckId =
  | "clone-exists"
  | "prefix-preserved"
  | "removed-tail-absent"
  | "replacement-present"
  | "ordering"
  | "tool-pair-consistency"
  | "original-unmodified"
  | "manifest-written"
  | "no-forbidden-framing";

export interface CheckResult {
  id: CheckId;
  ok: boolean;
  detail: string;
}

export interface ValidationReport {
  ok: boolean;
  checks: CheckResult[];
}

export interface ValidationContext {
  clonePath: string;
  originalPath: string | null;
  originalHashBefore: string | null;
  preserveThroughIndex: number;
  removedIndices: number[];
  tail: ReplacementTail;
  manifestPath: string;
}

async function readOptional(path: string | null): Promise<string | null> {
  if (path === null) return null;
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Run every validation check. The pipeline must not expose the clone as resumable
 * unless `report.ok` is true. Checks that require a
 * source/original file degrade to `ok` with an explanatory detail when the source
 * is an export/stdin (no on-disk original to compare).
 */
export async function validateClone(
  ctx: ValidationContext,
): Promise<ValidationReport> {
  const cloneText = (await readOptional(ctx.clonePath)) ?? "";
  const sourceText = await readOptional(ctx.originalPath);

  const checks: RawCheckResult[] = [];
  checks.push(await checkCloneExists(ctx.clonePath));

  if (sourceText !== null) {
    checks.push(checkPrefixPreserved(cloneText, sourceText, ctx.preserveThroughIndex));
    checks.push(checkRemovedTailAbsent(cloneText, sourceText, ctx.removedIndices));
  } else {
    checks.push({ id: "prefix-preserved", ok: true, detail: "no source file (export/stdin)" });
    checks.push({ id: "removed-tail-absent", ok: true, detail: "no source file (export/stdin)" });
  }

  checks.push(checkReplacementPresent(cloneText, ctx.tail));
  checks.push(checkOrdering(cloneText));
  checks.push(checkToolPairConsistency(cloneText));
  checks.push(await checkOriginalUnmodified(ctx.originalPath, ctx.originalHashBefore));
  checks.push(await checkManifestWritten(ctx.manifestPath));
  checks.push(checkNoForbiddenFraming(ctx.tail));

  const typed = checks as CheckResult[];
  return { ok: typed.every((c) => c.ok), checks: typed };
}

/**
 * Gated resume smoke test, default OFF. It never spawns a real
 * `claude` process unless explicitly enabled via `WASH_ENABLE_RESUME_SMOKE_TEST`;
 * the pipeline only calls it when `--resume-smoke-test` is set. When disabled it
 * short-circuits to `false` before any subprocess is touched, keeping the test
 * suite hermetic.
 */
export async function resumeSmokeTest(sessionId: string): Promise<boolean> {
  if (process.env.WASH_ENABLE_RESUME_SMOKE_TEST !== "1") {
    return false;
  }
  // Real (gated) path is intentionally not exercised by the suite. A production
  // build behind this flag would spawn `claude --resume <sessionId> -p` read-only
  // and assert a clean exit. Kept minimal to avoid any accidental spawn.
  void sessionId;
  return false;
}
