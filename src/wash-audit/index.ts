import { createHash } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { EvidenceBackedClaim } from "../replacement-tail/index.js";

interface PlanFields {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly cutId: string;
  readonly message: string;
}

export type AuditPlan = PlanFields &
  (
    | { readonly harness: "pi"; readonly cutKind: "entry" }
    | { readonly harness: "codex"; readonly cutKind: "turn" }
  );

/** Supplied by the host's independent verifier, never by the analyzer or writer. */
export interface VerifiedCandidate {
  readonly result: "verified";
  readonly cloneId: string;
  readonly approvalSha256: string;
  readonly method: string;
}

export interface AuditBinding {
  readonly plan: AuditPlan;
  readonly harnessVersion: string;
  readonly claims: readonly EvidenceBackedClaim[];
  readonly cloneId: string;
  readonly verification: VerifiedCandidate;
}

function sha256(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.toString("utf8") !== text) throw new Error("wash audit: text is not exact UTF-8");
  return createHash("sha256").update(bytes).digest("hex");
}
const digest = /^[a-f0-9]{64}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;

export function approvalSha256(plan: AuditPlan): string {
  // A versioned array fixes field order and prevents delimiter ambiguity.
  return sha256(
    JSON.stringify([
      "wash-approval-v1",
      plan.harness,
      plan.sourceId,
      plan.sourceRevision,
      plan.cutKind,
      plan.cutId,
      sha256(plan.message),
    ]),
  );
}

function buildAudit({ plan, harnessVersion, claims, cloneId, verification }: AuditBinding) {
  const approval = approvalSha256(plan);
  if (
    !(
      (plan.harness === "pi" && plan.cutKind === "entry") ||
      (plan.harness === "codex" && plan.cutKind === "turn")
    ) ||
    ![
      plan.sourceId,
      plan.sourceRevision,
      plan.cutId,
      cloneId,
      harnessVersion,
      verification.method,
    ].every((v) => identifier.test(v)) ||
    !plan.message ||
    verification.result !== "verified" ||
    cloneId === plan.sourceId ||
    cloneId !== verification.cloneId ||
    approval !== verification.approvalSha256
  )
    throw new Error("wash audit: verification does not match the approved plan and candidate");

  const ids = new Set<string>();
  const activeClaims = claims.map(({ id, kind, text, origin, evidence }) => {
    if (
      !identifier.test(id) ||
      ids.has(id) ||
      !text ||
      !plan.message.includes(text) ||
      !["verified-fact", "failed-path", "canonical-direction", "user-constraint"].includes(kind) ||
      !["transcript", "reviewer", "user-hint"].includes(origin) ||
      (origin === "transcript") !== evidence.length > 0 ||
      evidence.some(
        ({ recordIndex, sourceRecordSha256 }) =>
          !Number.isSafeInteger(recordIndex) || recordIndex < 0 || !digest.test(sourceRecordSha256),
      )
    ) {
      throw new Error("wash audit: invalid active claim or provenance");
    }
    ids.add(id);
    return {
      id,
      kind,
      origin,
      text_sha256: sha256(text),
      evidence: evidence.map(({ recordIndex, sourceRecordSha256 }) => ({
        snapshot_index: recordIndex,
        source_record_sha256: sourceRecordSha256,
      })),
    };
  });

  return {
    kind: "wash-audit",
    version: 1,
    harness: { id: plan.harness, version: harnessVersion },
    source: { id: plan.sourceId, revision: plan.sourceRevision },
    cut: { kind: plan.cutKind, id: plan.cutId },
    message_sha256: sha256(plan.message),
    approval_sha256: approval,
    active_claims: activeClaims,
    clone_id: cloneId,
    verification: { method: verification.method, result: verification.result },
  };
}

/** Strict comparison against trusted plan and verifier inputs, not proof the verifier ran. */
export function matchesSuccessAudit(value: unknown, binding: AuditBinding): boolean {
  try {
    return isDeepStrictEqual(value, buildAudit(binding));
  } catch {
    return false;
  }
}

/** Commit via a no-overwrite link, keeping incomplete bytes out of the final namespace. */
export async function commitSuccessAudit(
  privateDir: string,
  binding: AuditBinding,
): Promise<string> {
  const audit = buildAudit(binding);
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  const dir = await lstat(privateDir);
  if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077) !== 0)) {
    throw new Error("wash audit: output directory must be private");
  }
  const path = join(
    privateDir,
    `${audit.approval_sha256}-${sha256(audit.clone_id)}.wash-audit.json`,
  );
  const stage = await mkdtemp(join(privateDir, ".stage-"));
  let committed = false;
  try {
    const temp = join(stage, "audit.json");
    await chmod(stage, 0o700);
    const file = await open(temp, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(audit, null, 2)}\n`, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temp, path);
    committed = true;
  } finally {
    try {
      await rm(stage, { recursive: true, force: true });
    } catch (error) {
      // The atomic link is the commit point. A redundant staged copy is not a failed commit.
      if (!committed) throw error;
    }
  }
  return path;
}
