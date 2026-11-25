import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import type { ReplacementTail } from "../replacement-tail/index.js";
import {
  checkCloneExists,
  checkClaimProvenance,
  checkEffectiveLeaf,
  checkJsonlSyntax,
  checkManifestIntegrity,
  checkManifestWritten,
  checkNoForbiddenFraming,
  checkOrdering,
  checkOriginalUnmodified,
  checkPrefixPreserved,
  checkRemovedTailAbsent,
  checkReplacementPresent,
  checkSchemaKnown,
  checkSessionIdentity,
  checkToolPairConsistency,
} from "./checks.js";
import type { CheckResult as RawCheckResult } from "./checks.js";

export { writeErrorReport } from "./error-report.js";
export { hashFile, checkOriginalUnmodified } from "./checks.js";

export type CheckId =
  | "clone-exists"
  | "claim-provenance"
  | "jsonl-syntax"
  | "schema-known"
  | "session-identity"
  | "effective-leaf"
  | "prefix-preserved"
  | "removed-tail-absent"
  | "replacement-present"
  | "ordering"
  | "tool-pair-consistency"
  | "original-unmodified"
  | "manifest-written"
  | "manifest-integrity"
  | "resume-smoke"
  | "publication"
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
  sourceSnapshotPath?: string;
  expectedSessionId?: string;
  expectedLeafUuid: string;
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
export async function validateClone(ctx: ValidationContext): Promise<ValidationReport> {
  const cloneText = (await readOptional(ctx.clonePath)) ?? "";
  const sourceText = await readOptional(ctx.sourceSnapshotPath ?? ctx.originalPath);
  const manifestText = await readOptional(ctx.manifestPath);

  const checks: RawCheckResult[] = [];
  checks.push(await checkCloneExists(ctx.clonePath));
  checks.push(checkJsonlSyntax(cloneText));
  checks.push(checkSchemaKnown(cloneText));
  if (ctx.expectedSessionId !== undefined) {
    checks.push(checkSessionIdentity(cloneText, ctx.expectedSessionId));
  }
  checks.push(checkEffectiveLeaf(cloneText, ctx.expectedLeafUuid));

  if (sourceText !== null) {
    checks.push(checkPrefixPreserved(cloneText, sourceText, ctx.preserveThroughIndex));
    checks.push(checkRemovedTailAbsent(cloneText, sourceText, ctx.removedIndices));
    checks.push(checkClaimProvenance(sourceText, ctx.tail, manifestText ?? undefined));
  } else {
    checks.push({ id: "prefix-preserved", ok: true, detail: "no source file (export/stdin)" });
    checks.push({ id: "removed-tail-absent", ok: true, detail: "no source file (export/stdin)" });
    checks.push({ id: "claim-provenance", ok: true, detail: "no source file (export/stdin)" });
  }

  checks.push(checkReplacementPresent(cloneText, ctx.tail, ctx.expectedLeafUuid));
  checks.push(checkOrdering(cloneText));
  checks.push(checkToolPairConsistency(cloneText));
  const snapshotBytes = ctx.sourceSnapshotPath ? await readFile(ctx.sourceSnapshotPath) : undefined;
  checks.push(
    await checkOriginalUnmodified(ctx.originalPath, ctx.originalHashBefore, snapshotBytes),
  );
  checks.push(await checkManifestWritten(ctx.manifestPath));
  if (sourceText !== null && manifestText !== null) {
    checks.push(checkManifestIntegrity(cloneText, sourceText, manifestText));
  } else {
    checks.push({
      id: "manifest-integrity",
      ok: false,
      detail: "source snapshot or manifest unavailable",
    });
  }
  checks.push(checkNoForbiddenFraming(ctx.tail));

  const typed = checks as CheckResult[];
  return { ok: typed.every((c) => c.ok), checks: typed };
}

/** Real resume process seam. The pipeline calls it only for the explicit flag. */
export interface ResumeSmokeProcessResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type RunResumeSmokeProcess = (
  args: string[],
  prompt: string,
  cwd: string,
) => Promise<ResumeSmokeProcessResult>;

function safeSmokeEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const exact = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
    "TERM",
    "COLORTERM",
    "CI",
    "NO_COLOR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ]);
  const prefixes = ["ANTHROPIC_", "AWS_", "GOOGLE_", "CLOUD_ML_", "VERTEX_", "AZURE_"];
  return Object.fromEntries(
    Object.entries(source).filter(
      ([key, value]) =>
        value !== undefined &&
        (exact.has(key) || prefixes.some((prefix) => key.startsWith(prefix))),
    ),
  );
}

const systemRunResumeSmokeProcess: RunResumeSmokeProcess = (args, prompt, cwd) =>
  new Promise((resolve) => {
    const child = execFile(
      "claude",
      args,
      {
        cwd,
        env: safeSmokeEnvironment(process.env),
        timeout: 60000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({
          stdout: stdout?.toString() ?? "",
          stderr: stderr?.toString() ?? "",
          code: error ? 1 : 0,
        });
      },
    );
    child.stdin?.end(prompt);
  });

function smokePayload(stdout: string): {
  outerSessionId: string | null;
  payload: unknown;
} | null {
  try {
    const outer = JSON.parse(stdout) as unknown;
    if (outer && typeof outer === "object" && "result" in outer) {
      const envelope = outer as { result: unknown; session_id?: unknown };
      const result = envelope.result;
      let payload: unknown = result;
      if (typeof result === "string") {
        try {
          payload = JSON.parse(result);
        } catch {
          return null;
        }
      }
      return {
        outerSessionId: typeof envelope.session_id === "string" ? envelope.session_id : null,
        payload,
      };
    }
    return { outerSessionId: null, payload: outer };
  } catch {
    return null;
  }
}

/**
 * Explicit real-loader canary. `--no-session-persistence` prevents the probe
 * turn from being appended to the clone, and all tools/customizations are off.
 */
export async function resumeSmokeTest(
  sessionId: string,
  expectedPriorUserMessage: string,
  deps: { cwd: string; runProcess?: RunResumeSmokeProcess },
): Promise<boolean> {
  const schema = JSON.stringify({
    type: "object",
    properties: {
      loaded: { const: true },
      prior_user_message: { type: "string" },
    },
    required: ["loaded", "prior_user_message"],
    additionalProperties: false,
  });
  const args = [
    "--safe-mode",
    "--resume",
    sessionId,
    "-p",
    "--tools",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--no-chrome",
    "--max-turns",
    "1",
    "--output-format",
    "json",
    "--json-schema",
    schema,
  ];
  const prompt =
    "Loader canary only. Do not continue the task. Return loaded=true and copy, exactly and in full, the user message immediately before this canary into prior_user_message. Do not summarize or normalize it.";
  const result = await (deps.runProcess ?? systemRunResumeSmokeProcess)(args, prompt, deps.cwd);
  if (result.code !== 0) return false;
  const decoded = smokePayload(result.stdout);
  if (decoded?.outerSessionId !== sessionId) return false;
  const payload = decoded.payload;
  return Boolean(
    payload &&
    typeof payload === "object" &&
    (payload as { loaded?: unknown }).loaded === true &&
    (payload as { prior_user_message?: unknown }).prior_user_message === expectedPriorUserMessage,
  );
}
