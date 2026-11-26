import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterEach, describe, expect, it, type TestContext } from "vitest";
import { resolvePrivateDirectory } from "../../src/private-state/index.js";
import {
  approvalSha256,
  commitSuccessAudit,
  matchesSuccessAudit,
  type AuditBinding,
  type AuditPlan,
} from "../../src/wash-audit/index.js";
import { manifestContext } from "../manifest/helpers.js";
import { buildManifest } from "../../src/manifest/index.js";

const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const plan: AuditPlan = {
  harness: "pi",
  sourceId: "source-id",
  sourceRevision: "abc123",
  cutKind: "entry",
  cutId: "abcd1234",
  message: "I require the retained route.  Keep both spaces.\nUse the verified state.",
};
function binding(p: AuditPlan = plan): AuditBinding {
  return {
    plan: p,
    harnessVersion: "1.6.0",
    cloneId: "clone-id",
    claims: [
      {
        id: "claim-id",
        kind: "verified-fact",
        text: "Use the verified state.",
        origin: "transcript",
        evidence: [{ recordIndex: 2, sourceRecordSha256: "b".repeat(64) }],
      },
    ],
    verification: {
      result: "verified",
      cloneId: "clone-id",
      approvalSha256: approvalSha256(p),
      method: "native-loader",
    },
  };
}
function expectedAudit(p: AuditPlan) {
  return {
    kind: "wash-audit",
    version: 1,
    harness: { id: p.harness, version: "1.6.0" },
    source: { id: p.sourceId, revision: p.sourceRevision },
    cut: { kind: p.cutKind, id: p.cutId },
    message_sha256: hash(p.message),
    approval_sha256: hash(
      JSON.stringify([
        "wash-approval-v1",
        p.harness,
        p.sourceId,
        p.sourceRevision,
        p.cutKind,
        p.cutId,
        hash(p.message),
      ]),
    ),
    active_claims: [
      {
        id: "claim-id",
        kind: "verified-fact",
        origin: "transcript",
        text_sha256: hash("Use the verified state."),
        evidence: [{ snapshot_index: 2, source_record_sha256: "b".repeat(64) }],
      },
    ],
    clone_id: "clone-id",
    verification: { method: "native-loader", result: "verified" },
  };
}
const plans = [plan, { ...plan, harness: "codex", cutKind: "turn" }] as const;
const schema = JSON.parse(
  await readFile(new URL("../../schemas/wash-audit.v1.schema.json", import.meta.url), "utf8"),
);
const validate = new Ajv2020().compile(schema);
const dirs: string[] = [];
async function directory() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "wash-audit-test-"));
  dirs.push(dir);
  return dir;
}
async function storageDirectory(skip: TestContext["skip"]) {
  if (!["darwin", "linux"].includes(process.platform) || process.getuid?.() !== process.geteuid?.())
    skip("requires verifiable POSIX ownership");
  if (process.umask() & 0o700) skip("umask masks owner permissions required by private storage");
  const dir = await directory();
  // Skip only clean-fixture host refusals, not Git or publication failures.
  await resolvePrivateDirectory(dir).catch((error: unknown) => {
    if (
      error instanceof Error &&
      /^Wash private storage: (filesystem privacy could not be verified|ACL-free access could not be verified|unsafe directory or ancestor)$/.test(
        error.message,
      )
    )
      skip(error.message);
    throw error;
  });
  return dir;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("wash audit v1", () => {
  it.each(plans)("matches the $harness audit shape and exact approval digest", (p) => {
    const audit = expectedAudit(p);
    expect(approvalSha256(p)).toBe(audit.approval_sha256);
    expect(validate(audit), JSON.stringify(validate.errors)).toBe(true);
    expect(matchesSuccessAudit(audit, binding(p))).toBe(true);
  });

  for (const p of plans) {
    it(`commits a schema-valid verified ${p.harness} audit`, async ({ skip }) => {
      const approved = binding(p);
      const dir = await storageDirectory(skip);
      const path = await commitSuccessAudit(dir, approved);
      const text = await readFile(path, "utf8");
      const audit = JSON.parse(text);
      expect(validate(audit), JSON.stringify(validate.errors)).toBe(true);
      expect(matchesSuccessAudit(audit, approved)).toBe(true);
      expect(audit).toEqual(expectedAudit(p));
      expect(text).not.toContain("Keep both spaces");
      expect(text).not.toContain("Use the verified state.");
      expect((await readdir(dir)).some((name) => name.startsWith(".stage-"))).toBe(false);
    });
  }

  it("rejects changes to approval, identity, and verification before staging", async () => {
    const approved = binding();
    const dir = await directory();
    for (const changes of [
      { sourceId: "other" },
      { sourceRevision: "new" },
      { cutId: "elsewhere" },
      { message: plan.message + " " },
    ]) {
      await expect(
        commitSuccessAudit(dir, { ...approved, plan: { ...plan, ...changes } }),
      ).rejects.toThrow(/does not match/);
    }
    await expect(commitSuccessAudit(dir, { ...approved, cloneId: "other-clone" })).rejects.toThrow(
      /does not match/,
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses stale or failed audit shapes", () => {
    const approved = binding();
    const audit = expectedAudit(plan);
    for (const changes of [
      { source: { ...audit.source, revision: "new" } },
      { cut: { ...audit.cut, id: "changed" } },
      { message_sha256: "0".repeat(64) },
      { clone_id: "other-clone" },
    ]) {
      expect(matchesSuccessAudit({ ...audit, ...changes }, approved)).toBe(false);
    }
    const failed = { ...audit, verification: { method: "native-loader", result: "failed" } };
    expect(validate(failed)).toBe(false);
    expect(matchesSuccessAudit(failed, approved)).toBe(false);
  });

  it("rejects malformed Unicode instead of binding its replacement character", async () => {
    const wellFormed = { ...plan, message: `${plan.message} \uFFFD` };
    const approved = binding(wellFormed);
    const malformed = { ...wellFormed, message: `${plan.message} \uD800` };
    expect(() => approvalSha256(malformed)).toThrow(/not exact UTF-8/);
    const dir = await directory();
    await expect(commitSuccessAudit(dir, { ...approved, plan: malformed })).rejects.toThrow(
      /not exact UTF-8/,
    );
    expect(await readdir(dir)).toEqual([]);
    expect(matchesSuccessAudit(expectedAudit(wellFormed), approved)).toBe(true);
  });

  it("does not replace an existing file or leave staged success output after a failed commit", async ({
    skip,
  }) => {
    const approved = binding();
    const dir = await storageDirectory(skip);
    const path = await commitSuccessAudit(dir, approved);
    const original = await readFile(path);
    await expect(commitSuccessAudit(dir, approved)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(path)).toEqual(original);
    expect(await readdir(dir)).toEqual([path.split(/[\\/]/).at(-1)]);
  });

  it("keeps Claude v0.3 distinct and readable", () => {
    const legacy = JSON.parse(JSON.stringify(buildManifest(manifestContext())));
    expect(legacy.version).toBe("0.3");
    expect(validate(legacy)).toBe(false);
    expect(matchesSuccessAudit(legacy, binding())).toBe(false);
  });
});
