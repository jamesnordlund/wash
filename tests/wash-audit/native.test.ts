import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterEach, expect, it, vi, type TestContext } from "vitest";
import { digestPrivateFile, resolvePrivateDirectory } from "../../src/private-state/index.js";
import {
  commitNativeSuccessAudit,
  nativePlanSha256,
  matchesNativeSuccessAudit,
  type NativeAuditBinding,
} from "../../src/wash-audit/index.js";

// Keep real storage and digest checks; inject a change between the two digest reads.
vi.mock("../../src/private-state/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/private-state/index.js")>();
  return { ...actual, digestPrivateFile: vi.fn(actual.digestPrivateFile) };
});

const validate = new Ajv2020().compile(
  JSON.parse(
    await readFile(new URL("../../schemas/wash-audit.v2.schema.json", import.meta.url), "utf8"),
  ),
);
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const roots: string[] = [];
async function directory() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "wash-native-audit-"));
  roots.push(root);
  return root;
}
function paths(root: string) {
  const sessionDir = join(root, "sessions");
  return {
    sessionDir,
    publishedPath: join(sessionDir, "fixture.jsonl"),
    auditDir: join(root, "state", "audit"),
  };
}
const bytes = Buffer.from("synthetic native bytes: π\n");
function nativeBinding(): NativeAuditBinding {
  const plan = {
    harness: "pi",
    harnessVersion: "1.6.0",
    profile: "test-reviewer",
    sourceId: "source-id",
    sourceRevision: hash("synthetic source"),
    workspace: "/synthetic/private-workspace",
    branchId: "end-of-branch",
    cutKind: "entry",
    cutId: "entry-id",
    message: "Synthetic full correction.\nMatch λ exactly.",
  } as const;
  const planSha256 = nativePlanSha256(plan);
  const approval = { planSha256, sha256: hash("synthetic approval event") };
  return {
    plan,
    approval,
    verification: {
      result: "verified",
      method: "pi-session-manager",
      cloneId: "clone-id",
      cloneSha256: hash(bytes),
      planSha256,
      approvalSha256: approval.sha256,
    },
  };
}
async function fixture(skip: TestContext["skip"]) {
  if (!["darwin", "linux"].includes(process.platform) || process.getuid?.() !== process.geteuid?.())
    skip("requires verifiable POSIX ownership");
  if (process.umask() & 0o700) skip("umask masks owner permissions required by private storage");
  const root = await directory();
  // Skip only clean-fixture host refusals, not Git or publication failures.
  await resolvePrivateDirectory(root).catch((error: unknown) => {
    if (
      error instanceof Error &&
      /^Wash private storage: (filesystem privacy could not be verified|ACL-free access could not be verified|unsafe directory or ancestor)$/.test(
        error.message,
      )
    )
      skip(error.message);
    throw error;
  });
  const f = paths(root);
  await mkdir(f.sessionDir, { mode: 0o700 });
  await writeFile(f.publishedPath, bytes, { mode: 0o600 });
  return { root, ...f, binding: nativeBinding() };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function expectedAudit({ plan, approval }: NativeAuditBinding, published: Buffer) {
  return {
    kind: "wash-audit",
    version: 2,
    harness: { id: "pi", version: plan.harnessVersion },
    plan_sha256: hash(
      JSON.stringify([
        "wash-native-plan-v1",
        plan.harness,
        plan.harnessVersion,
        plan.profile,
        plan.sourceId,
        plan.sourceRevision,
        hash(plan.workspace),
        plan.branchId,
        plan.cutKind,
        plan.cutId,
        hash(plan.message),
      ]),
    ),
    approval_sha256: approval.sha256,
    message_sha256: hash(plan.message),
    source: { id: "source-id", revision: plan.sourceRevision },
    cut: { kind: "entry", id: "entry-id" },
    clone_id: "clone-id",
    clone_sha256_at_publication: hash(published),
    verification: { method: "pi-session-manager", result: "verified" },
  };
}

it("matches the v2 audit shape and exact native plan digest", () => {
  const binding = nativeBinding();
  const audit = expectedAudit(binding, bytes);
  expect(nativePlanSha256(binding.plan)).toBe(audit.plan_sha256);
  expect(validate(audit), JSON.stringify(validate.errors)).toBe(true);
  expect(matchesNativeSuccessAudit(audit, binding)).toBe(true);
  expect(
    matchesNativeSuccessAudit({ ...audit, clone_sha256_at_publication: hash("other") }, binding),
  ).toBe(false);
  const extra = { ...audit, correction: binding.plan.message };
  expect(validate(extra)).toBe(false);
  expect(matchesNativeSuccessAudit(extra, binding)).toBe(false);
});

it("commits a minimal v2 audit bound to the exact approved plan and actual published bytes", async ({
  skip,
}) => {
  const f = await fixture(skip);
  const path = await commitNativeSuccessAudit(f, f.binding);
  const text = await readFile(path, "utf8");
  const audit = JSON.parse(text);
  expect(validate(audit), JSON.stringify(validate.errors)).toBe(true);
  expect(audit).toEqual(expectedAudit(f.binding, await readFile(f.publishedPath)));
  for (const privateText of [
    f.binding.plan.message,
    f.binding.plan.workspace,
    bytes.toString().trim(),
    "active_claims",
  ]) {
    expect(text).not.toContain(privateText);
  }
  expect(await readdir(f.auditDir)).toHaveLength(1);
});

it("rejects stale plans, approvals, and verifier bindings before creating state", async () => {
  const root = await directory();
  const f = paths(root);
  const binding = nativeBinding();
  const { plan, approval, verification } = binding;
  for (const delta of [
    { message: plan.message + " " },
    { sourceRevision: hash("new revision") },
    { cutId: "new-cut" },
    { workspace: "/other" },
    { branchId: "other-branch" },
    { profile: "other-profile" },
  ]) {
    await expect(
      commitNativeSuccessAudit(f, { ...binding, plan: { ...plan, ...delta } }),
    ).rejects.toThrow(/match/i);
  }
  await expect(
    commitNativeSuccessAudit(f, {
      ...binding,
      approval: { ...approval, sha256: hash("different approval") },
    }),
  ).rejects.toThrow(/match/i);
  await expect(
    commitNativeSuccessAudit(f, {
      ...binding,
      verification: { ...verification, cloneId: plan.sourceId },
    }),
  ).rejects.toThrow(/match/i);
  expect(await readdir(root)).toEqual([]);
});

it("rejects stale, unsafe, aliased, or absent published artifacts with no success audit", async ({
  skip,
}) => {
  const f = await fixture(skip);
  await writeFile(f.publishedPath, "different bytes\n");
  await expect(commitNativeSuccessAudit(f, f.binding)).rejects.toThrow(/changed/i);
  await writeFile(f.publishedPath, bytes);
  const notPrivateFile = /published file is not a supported private regular file/i;
  await chmod(f.publishedPath, 0o644);
  await expect(commitNativeSuccessAudit(f, f.binding)).rejects.toThrow(notPrivateFile);
  await chmod(f.publishedPath, 0o600);
  const alias = join(f.sessionDir, "other.jsonl");
  await symlink(f.publishedPath, alias);
  await expect(commitNativeSuccessAudit({ ...f, publishedPath: alias }, f.binding)).rejects.toThrow(
    notPrivateFile,
  );
  await expect(
    commitNativeSuccessAudit({ ...f, publishedPath: join(f.sessionDir, "missing") }, f.binding),
  ).rejects.toThrow(/published file is unavailable/i);
  await expect(
    commitNativeSuccessAudit({ ...f, auditDir: join(f.sessionDir, "audit") }, f.binding),
  ).rejects.toThrow(/overlap/i);
  expect(await readdir(f.root)).toEqual(["sessions"]);
  expect((await readdir(f.sessionDir)).sort()).toEqual(["fixture.jsonl", "other.jsonl"]);
});

it("does not link an audit when the published clone changes during audit staging", async ({
  skip,
}) => {
  const f = await fixture(skip);
  const digest = vi.mocked(digestPrivateFile).getMockImplementation()!;
  vi.mocked(digestPrivateFile).mockImplementationOnce(async (dir, path) => {
    const verified = await digest(dir, path);
    await writeFile(path, "clone changed after initial audit check\n");
    return verified;
  });
  await expect(commitNativeSuccessAudit(f, f.binding)).rejects.toThrow(/changed/i);
  expect(await readdir(f.auditDir)).toEqual([]);
});

it("runs the authority guards only after staging and never links on a rejected guard", async ({
  skip,
}) => {
  const f = await fixture(skip);
  const beforeCommit = vi.fn(async () => {
    const [stage, ...rest] = await readdir(f.auditDir);
    expect(stage).toMatch(/^\.stage-/);
    expect(rest).toEqual([]);
    expect(JSON.parse(await readFile(join(f.auditDir, stage!, "audit.json"), "utf8"))).toEqual(
      expectedAudit(f.binding, bytes),
    );
  });
  const atCommit = vi.fn(() => {
    throw new Error("stale review");
  });
  await expect(
    commitNativeSuccessAudit({ ...f, beforeCommit, atCommit }, f.binding),
  ).rejects.toThrow("stale review");
  expect(beforeCommit).toHaveBeenCalledOnce();
  expect(atCommit).toHaveBeenCalledOnce();
  expect(await readdir(f.auditDir)).toEqual([]);
  expect(await readFile(f.publishedPath)).toEqual(bytes);
});

it("does not overwrite a success audit, even with concurrent contenders", async ({ skip }) => {
  const f = await fixture(skip);
  const results = await Promise.allSettled([
    commitNativeSuccessAudit(f, f.binding),
    commitNativeSuccessAudit(f, f.binding),
  ]);
  const winners = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  expect(winners).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "EEXIST" },
  });
  const original = await readFile(winners[0]!);
  await expect(commitNativeSuccessAudit(f, f.binding)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(winners[0]!)).toEqual(original);
  expect(await readdir(f.auditDir)).toHaveLength(1);
  // The final name may already be a symlink; the link must not follow or replace it.
  await rm(winners[0]!);
  await symlink(f.publishedPath, winners[0]!);
  await expect(commitNativeSuccessAudit(f, f.binding)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(winners[0]!)).toEqual(bytes);
  expect(await readFile(f.publishedPath)).toEqual(bytes);
});

it("rejects unsafe audit roots without writing through an alias", async ({ skip }) => {
  const f = await fixture(skip);
  const target = join(f.root, "target");
  await mkdir(target, { mode: 0o700 });
  const alias = join(f.root, "alias");
  await symlink(target, alias, "dir");
  await expect(
    commitNativeSuccessAudit({ ...f, auditDir: join(alias, "new") }, f.binding),
  ).rejects.toThrow(/unsafe/i);
  await chmod(target, 0o755);
  await expect(commitNativeSuccessAudit({ ...f, auditDir: target }, f.binding)).rejects.toThrow(
    /destination must be .* \(0700\)/i,
  );
  expect(await readdir(target)).toEqual([]);
});
