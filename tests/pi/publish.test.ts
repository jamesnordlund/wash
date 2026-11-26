import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commitVerifiedPiCandidate } from "../../src/pi/publish.js";
import { approvalSha256 } from "../../src/wash-audit/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "wash-pi-commit-test-"));
  roots.push(root);
  const destination = join(root, "sessions");
  const directory = join(root, "audits");
  const path = join(root, "candidate.jsonl");
  await mkdir(destination);
  const bytes = '{"synthetic":"verified fixture bytes"}\n';
  await writeFile(path, bytes, { mode: 0o600 });
  const candidate = {
    path,
    id: "new-id",
    method: "pi-session-manager",
    correctionId: "correction-id",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  } as const;
  const plan = {
    harness: "pi",
    cutKind: "entry",
    cutId: "retained",
    sourceId: "source-id",
    sourceRevision: "revision",
    message: "Use the retained route.",
  } as const;
  return { candidate, destination, audit: { directory, version: "1.6.0" }, plan, bytes };
}

describe("Pi audited publication", () => {
  it("binds the verified clone and approved plan in the committed audit", async () => {
    const { candidate, destination, audit, plan, bytes } = await fixture();
    const approved = approvalSha256(plan);
    await commitVerifiedPiCandidate(candidate, destination, audit, plan, approved, []);
    expect(await readFile(join(destination, "candidate.jsonl"), "utf8")).toBe(bytes);
    const files = await readdir(audit.directory);
    expect(files).toHaveLength(1);
    expect(JSON.parse(await readFile(join(audit.directory, files[0]!), "utf8"))).toMatchObject({
      approval_sha256: approved,
      clone_id: candidate.id,
      verification: { method: candidate.method, result: "verified" },
    });
  });

  it("removes only its candidate if the audit commit fails", async () => {
    const { candidate, destination, audit, plan, bytes } = await fixture();
    await writeFile(audit.directory, "another writer owns this path", { flag: "wx" });
    await writeFile(join(destination, "other.jsonl"), "unrelated session");
    await expect(
      commitVerifiedPiCandidate(candidate, destination, audit, plan, approvalSha256(plan), []),
    ).rejects.toThrow(/audit failed; the clone was not published/);
    expect(await readdir(destination)).toEqual(["other.jsonl"]);
    expect(await readFile(candidate.path, "utf8")).toBe(bytes);
    expect(await readFile(audit.directory, "utf8")).toBe("another writer owns this path");
  });

  it("rejects a stale approval without touching the discovery or audit directories", async () => {
    const { candidate, destination, audit, plan } = await fixture();
    await mkdir(audit.directory);
    await chmod(audit.directory, 0o700);
    await expect(
      commitVerifiedPiCandidate(
        candidate,
        destination,
        audit,
        { ...plan, message: plan.message + " " },
        approvalSha256(plan),
        [],
      ),
    ).rejects.toThrow(/changed after approval/);
    expect(await readdir(destination)).toEqual([]);
    expect(await readdir(audit.directory)).toEqual([]);
  });
});
