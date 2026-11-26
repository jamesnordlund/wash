import { createHash } from "node:crypto";
import { lstat, readFile, unlink } from "node:fs/promises";
import type { EvidenceBackedClaim } from "../replacement-tail/index.js";
import { approvalSha256, commitSuccessAudit, type AuditPlan } from "../wash-audit/index.js";
import {
  publishCandidate,
  stageCandidate,
  verifyCandidate,
  type ExpectedPrefix,
  type OpenSession,
  type Snapshot,
} from "./session.js";

export interface PiAuditDestination {
  readonly directory: string;
  readonly version: string;
}

type Verified = Awaited<ReturnType<typeof verifyCandidate>>;

export async function commitVerifiedPiCandidate(
  candidate: Verified,
  destination: string,
  audit: PiAuditDestination,
  plan: Extract<AuditPlan, { harness: "pi" }>,
  approvedSha256: string,
  claims: readonly EvidenceBackedClaim[],
): Promise<void> {
  const verifiedSha256 = approvalSha256(plan);
  if (verifiedSha256 !== approvedSha256) throw new Error("Wash plan changed after approval");
  const path = await publishCandidate(candidate, destination);
  try {
    await commitSuccessAudit(audit.directory, {
      plan,
      harnessVersion: audit.version,
      claims,
      cloneId: candidate.id,
      verification: {
        result: "verified",
        method: candidate.method,
        cloneId: candidate.id,
        approvalSha256: verifiedSha256,
      },
    });
  } catch {
    try {
      const published = await lstat(path, { bigint: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (published) {
        const source = await lstat(candidate.path, { bigint: true });
        if (
          !published.isFile() ||
          published.dev !== source.dev ||
          published.ino !== source.ino ||
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex") !== candidate.sha256
        ) {
          throw new Error("candidate changed during finalization");
        }
        await unlink(path);
      }
    } catch {
      throw new Error(
        "Wash audit failed; clone removal could not be confirmed. No resume instruction was issued.",
      );
    }
    throw new Error("Wash audit failed; the clone was not published");
  }
}

export async function finishPiWash(input: {
  snapshot: Snapshot;
  prefix: ExpectedPrefix;
  plan: Extract<AuditPlan, { harness: "pi" }>;
  approvedSha256: string;
  claims: readonly EvidenceBackedClaim[];
  open: OpenSession;
  audit: PiAuditDestination;
  assertCurrent(): Promise<void>;
}): Promise<string> {
  const { snapshot, prefix, plan, open, claims, audit, approvedSha256, assertCurrent } = input;
  if (
    approvalSha256(plan) !== approvedSha256 ||
    plan.sourceId !== snapshot.sourceId ||
    plan.sourceRevision !== snapshot.revision ||
    prefix.entries.at(-1)?.id !== plan.cutId
  )
    throw new Error("Wash plan changed after approval");
  await assertCurrent();
  const candidate = await stageCandidate(snapshot, plan.cutId, plan.message);
  const verified = await verifyCandidate(open, candidate, prefix, snapshot.sourceId, plan.message);
  await assertCurrent();
  await commitVerifiedPiCandidate(verified, snapshot.dir, audit, plan, approvedSha256, claims);
  return verified.id;
}
