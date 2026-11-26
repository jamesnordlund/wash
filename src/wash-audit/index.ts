import { createHash } from "node:crypto";
import { linkSync } from "node:fs";
import { chmod, mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digestPrivateFile, resolvePrivateDirectory } from "../private-state/index.js";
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

/** Legacy v1 compatibility; use commitNativeSuccessAudit for new publication. */
export async function commitSuccessAudit(
  privateDir: string,
  binding: AuditBinding,
): Promise<string> {
  const audit = buildAudit(binding);
  return commitAudit(await resolvePrivateDirectory(privateDir, { create: true }), audit);
}

export interface NativeAuditPlan {
  readonly harness: "pi";
  readonly harnessVersion: string;
  readonly profile: string;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly workspace: string;
  readonly branchId: string;
  readonly cutKind: "entry";
  readonly cutId: string;
  readonly message: string;
}

export interface NativeAuditBinding {
  readonly plan: NativeAuditPlan;
  /** Supplied by the trusted reviewer after consuming a one-shot approval, not a credential. */
  readonly approval: { readonly planSha256: string; readonly sha256: string };
  /** Supplied by the adapter after independently reopening the same candidate. */
  readonly verification: VerifiedCandidate & {
    readonly planSha256: string;
    readonly cloneSha256: string;
  };
}

/** Exact manual plan binding; this digest alone does not authorize publication. */
export function nativePlanSha256(plan: NativeAuditPlan): string {
  return sha256(
    JSON.stringify([
      "wash-native-plan-v1",
      plan.harness,
      plan.harnessVersion,
      plan.profile,
      plan.sourceId,
      plan.sourceRevision,
      sha256(plan.workspace),
      plan.branchId,
      plan.cutKind,
      plan.cutId,
      sha256(plan.message),
    ]),
  );
}

function buildNativeAudit({ plan, approval, verification }: NativeAuditBinding) {
  const planSha256 = nativePlanSha256(plan);
  if (
    plan.harness !== "pi" ||
    plan.cutKind !== "entry" ||
    !plan.message ||
    !plan.workspace ||
    ![
      plan.sourceId,
      plan.branchId,
      plan.cutId,
      plan.harnessVersion,
      plan.profile,
      verification.cloneId,
      verification.method,
    ].every((value) => typeof value === "string" && identifier.test(value)) ||
    ![plan.sourceRevision, approval.sha256, verification.cloneSha256].every(
      (value) => typeof value === "string" && digest.test(value),
    ) ||
    verification.result !== "verified" ||
    verification.cloneId === plan.sourceId ||
    approval.planSha256 !== planSha256 ||
    verification.planSha256 !== planSha256 ||
    verification.approvalSha256 !== approval.sha256
  ) {
    throw new Error("wash audit: verification does not match the approved plan and candidate");
  }
  return {
    kind: "wash-audit",
    version: 2,
    harness: { id: plan.harness, version: plan.harnessVersion },
    source: { id: plan.sourceId, revision: plan.sourceRevision },
    cut: { kind: plan.cutKind, id: plan.cutId },
    plan_sha256: planSha256,
    approval_sha256: approval.sha256,
    message_sha256: sha256(plan.message),
    clone_id: verification.cloneId,
    clone_sha256_at_publication: verification.cloneSha256,
    verification: { method: verification.method, result: verification.result },
  };
}

/** Compare a persisted v2 audit to trusted bindings (not to a possibly resumed/mutated clone). */
export function matchesNativeSuccessAudit(value: unknown, binding: NativeAuditBinding): boolean {
  try {
    return isDeepStrictEqual(value, buildNativeAudit(binding));
  } catch {
    return false;
  }
}

/**
 * Trusted adapter only: after no-clobber clone publication, pass the exact returned path,
 * in the preflighted session directory. This helper does not publish or roll back a clone,
 * run native readback, establish approval authority, or protect against a same-user adversary.
 * No resume instruction on rejection; the adapter must handle incomplete publication.
 */
export async function commitNativeSuccessAudit(
  {
    auditDir,
    sessionDir,
    publishedPath,
    trustedSystemGit,
    beforeCommit,
    atCommit,
  }: {
    auditDir: string;
    sessionDir: string;
    publishedPath: string;
    trustedSystemGit?: boolean;
    /** Runs after staged audit sync and clone digest verification, just before the link. */
    beforeCommit?: () => Promise<void>;
    /** Last synchronous guard, with no event-loop yield before the link. */
    atCommit?: () => void;
  },
  binding: NativeAuditBinding,
): Promise<string> {
  const audit = buildNativeAudit(binding);
  const session = await resolvePrivateDirectory(sessionDir, { trustedSystemGit });
  const assertVerifiedBytes = async () => {
    if ((await digestPrivateFile(session, publishedPath)) !== audit.clone_sha256_at_publication) {
      throw new Error("wash audit: published clone changed after native verification");
    }
  };
  await assertVerifiedBytes();
  const dir = await resolvePrivateDirectory(auditDir, {
    create: true,
    disjointFrom: session,
    trustedSystemGit,
  });
  return commitAudit(
    dir,
    audit,
    async () => {
      await assertVerifiedBytes();
      await beforeCommit?.();
    },
    atCommit,
  );
}

/** Single commit point for all audit versions. No rename fallback. */
async function commitAudit(
  privateDir: string,
  audit: { approval_sha256: string; clone_id: string },
  beforeLink?: () => Promise<void>,
  atLink?: () => void,
): Promise<string> {
  const path = join(
    privateDir,
    `${audit.approval_sha256}-${sha256(audit.clone_id)}.wash-audit.json`,
  );
  let stage: string | undefined;
  let committed = false;
  try {
    stage = await mkdtemp(join(privateDir, ".stage-"));
    const temp = join(stage, "audit.json");
    await chmod(stage, 0o700);
    const file = await open(temp, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(audit, null, 2)}\n`, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await beforeLink?.();
    // Do not yield to terminal/source event handlers between this check and the link.
    atLink?.();
    linkSync(temp, path);
    committed = true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code) throw error;
    const detail = code === "EEXIST" ? "destination already exists" : "commit unavailable";
    throw Object.assign(new Error(`wash audit: ${detail}`), { code });
  } finally {
    if (stage) {
      try {
        await rm(stage, { recursive: true, force: true });
      } catch {
        // The atomic link is the commit point. A redundant staged copy is not a failed commit.
        if (!committed)
          throw new Error("wash audit: commit failed and staging cleanup could not be confirmed");
      }
    }
  }
  return path;
}
