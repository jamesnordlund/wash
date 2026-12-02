import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefixAt } from "../../src/pi/native-context.js";
import { finishPiWash, nativePlanSha256, preflightPiStorage } from "../../src/pi/publish.js";
import { snapshotSession, type PiEntry, type PiSession } from "../../src/pi/session.js";
import { commitNativeSuccessAudit, type NativeAuditPlan } from "../../src/wash-audit/index.js";
import { digestPrivateFile, resolvePrivateDirectory } from "../../src/private-state/index.js";

vi.mock("../../src/private-state/index.js", () => ({
  resolvePrivateDirectory: vi.fn(async (path: string, { create = false } = {}) => {
    if (create) await mkdir(path, { recursive: true, mode: 0o700 });
    return realpath(path);
  }),
  digestPrivateFile: vi.fn(async (_dir: string, path: string) => {
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  }),
}));
vi.mock("../../src/wash-audit/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/wash-audit/index.js")>();
  return { ...actual, commitNativeSuccessAudit: vi.fn(actual.commitNativeSuccessAudit) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "wash-pi-publish-")));
  roots.push(root);
  const [cwd, agentDir, sessionDir] = ["workspace", "agent", "sessions ' test"].map((name) =>
    join(root, name),
  ) as [string, string, string];
  for (const path of [cwd, agentDir, sessionDir]) await mkdir(path, { mode: 0o700 });
  const auditDir = join(agentDir, "wash-audits");
  const stageRoot = join(agentDir, "wash-stage");
  const sourcePath = join(sessionDir, "source.jsonl");
  const header = { type: "session", version: 3, id: "source-id", cwd };
  const entries: PiEntry[] = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      message: { role: "user", content: "Retained user" },
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Retained answer" }],
        stopReason: "stop",
      },
    },
    {
      id: "u2",
      parentId: "a1",
      type: "message",
      message: { role: "user", content: "Omitted turn" },
    },
  ];
  const jsonl = (parts: unknown[]) => parts.map((part) => JSON.stringify(part)).join("\n") + "\n";
  const original = jsonl([header, ...entries]);
  await writeFile(sourcePath, original);

  function native(parts: unknown[], filename?: string, directory = sessionDir): PiSession {
    let current = parts[0] as typeof header;
    let records = parts.slice(1) as PiEntry[];
    let leaf = records.at(-1)?.id ?? "";
    return {
      getSessionFile: () => filename,
      getSessionId: () => current.id,
      getSessionDir: () => directory,
      getLeafId: () => leaf,
      getHeader: () => current,
      getEntries: () => records,
      getBranch(at = leaf) {
        const branch: PiEntry[] = [];
        let item = records.find(({ id }) => id === at);
        while (item) {
          branch.unshift(item);
          item = records.find(({ id }) => id === item?.parentId);
        }
        return branch;
      },
      branch(at) {
        leaf = at;
      },
      buildSessionContext() {
        return {
          messages: this.getBranch().flatMap((entry) => (entry.message ? [entry.message] : [])),
          thinkingLevel: "off",
          model: null,
        };
      },
      buildSessionProjection() {
        return { ...this.buildSessionContext(), entries: [] };
      },
      createBranchedSession(at) {
        const parentSession = filename;
        filename = join(directory, "clone.jsonl");
        current = Object.assign({ ...current, id: "clone-id" }, { parentSession });
        records = [...this.getBranch(at)];
        leaf = at;
        writeFileSync(filename, jsonl([current, ...records]), { flag: "wx", mode: 0o600 });
        return filename;
      },
      appendMessage(message) {
        const correction = { id: "tail", parentId: leaf, type: "message", message };
        records.push(correction);
        appendFileSync(filename!, jsonl([correction]));
        leaf = correction.id;
        return leaf;
      },
    };
  }

  const open = (file: string, directory?: string) =>
    native(
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      file,
      directory,
    );
  const active = open(sourcePath, sessionDir);
  const snapshot = await snapshotSession(active, cwd, (_cwd, parts) => native(parts));
  const prefix = prefixAt(snapshot, { legalCuts: [{ id: "a1" }] }, "a1");
  const message = "  Réviser 水  \n\nKeep this line.  ";
  const plan: NativeAuditPlan = Object.freeze({
    harness: "pi",
    harnessVersion: "1.6.0",
    profile: "pi-1.6.0-macos-operator-tui",
    sourceId: snapshot.sourceId,
    sourceRevision: snapshot.revision,
    workspace: snapshot.workspace,
    branchId: snapshot.leaf,
    cutKind: "entry",
    cutId: "a1",
    message,
  });
  const approval = {
    planSha256: nativePlanSha256(plan),
    sha256: randomBytes(32).toString("hex"),
  };
  let available = true;
  const cleanupWarning = vi.fn();
  const input = {
    snapshot,
    prefix,
    plan,
    open,
    agentDir,
    assertCurrent: () => snapshot.assertFresh(active, cwd),
    checkAuthority: vi.fn(),
    consumeApproval(presented: NativeAuditPlan) {
      if (!available || presented !== plan) return;
      available = false;
      return approval;
    },
    cleanupWarning,
  };
  return {
    root,
    cwd,
    agentDir,
    sessionDir,
    auditDir,
    stageRoot,
    sourcePath,
    original,
    active,
    snapshot,
    plan,
    message,
    input,
    cleanupWarning,
  };
}

describe("development-only Pi publication module", () => {
  it("hashes the complete native plan deterministically", async () => {
    const f = await fixture();
    const digest = nativePlanSha256(f.plan);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(nativePlanSha256({ ...f.plan })).toBe(digest);
    expect(nativePlanSha256({ ...f.plan, message: `${f.message}!` })).not.toBe(digest);
  });

  it("preflights private storage without creating a stage", async () => {
    const f = await fixture();
    await expect(preflightPiStorage(f.cwd, f.sessionDir, f.agentDir)).resolves.toEqual({
      sessionDir: f.sessionDir,
      appDir: f.agentDir,
      stageRoot: f.stageRoot,
    });
    await expect(readdir(f.stageRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(preflightPiStorage(f.cwd, f.sessionDir, f.sessionDir)).rejects.toThrow(/overlap/);
  });

  it("publishes the exact candidate and commits one bound audit", async () => {
    const f = await fixture();
    await expect(finishPiWash(f.input)).resolves.toBe("clone-id");

    const clone = join(f.sessionDir, "clone.jsonl");
    expect(f.input.open(clone).buildSessionContext().messages.at(-1)?.content).toBe(f.message);
    expect(JSON.parse((await readFile(clone, "utf8")).split("\n")[0]!)).not.toHaveProperty(
      "parentSession",
    );
    const auditFiles = await readdir(f.auditDir);
    expect(auditFiles).toHaveLength(1);
    const audit = JSON.parse(await readFile(join(f.auditDir, auditFiles[0]!), "utf8"));
    expect(audit).toMatchObject({
      version: 2,
      clone_id: "clone-id",
      cut: { id: "a1" },
      clone_sha256_at_publication: createHash("sha256")
        .update(await readFile(clone))
        .digest("hex"),
    });
    expect(
      vi
        .mocked(resolvePrivateDirectory)
        .mock.calls.every(([, options]) => Boolean(options?.trustedSystemGit)),
    ).toBe(true);
    expect(await readdir(f.stageRoot)).toEqual([]);
    expect(await readFile(f.sourcePath, "utf8")).toBe(f.original);

    await expect(finishPiWash(f.input)).rejects.toThrow(/approval is absent, already used/);
    expect(await readdir(f.auditDir)).toEqual(auditFiles);
  });

  it("requires approval before creating publication artifacts", async () => {
    const f = await fixture();
    await expect(finishPiWash({ ...f.input, consumeApproval: () => undefined })).rejects.toThrow(
      /approval is absent/,
    );
    await expect(readdir(f.stageRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(f.auditDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(f.sessionDir)).toEqual([basename(f.sourcePath)]);
  });

  it("rolls back the clone when its audit cannot commit", async () => {
    const f = await fixture();
    vi.mocked(commitNativeSuccessAudit).mockRejectedValueOnce(new Error("audit sentinel"));
    await expect(finishPiWash(f.input)).rejects.toThrow(/clone was rolled back/);
    expect(await readdir(f.sessionDir)).toEqual([basename(f.sourcePath)]);
    expect(await readdir(f.stageRoot)).toEqual([]);
    expect(f.cleanupWarning).not.toHaveBeenCalled();
    expect(await readFile(f.sourcePath, "utf8")).toBe(f.original);
  });

  it("never overwrites an existing clone filename", async () => {
    const f = await fixture();
    const clone = join(f.sessionDir, "clone.jsonl");
    await writeFile(clone, "different owner");
    await expect(finishPiWash(f.input)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(clone, "utf8")).toBe("different owner");
    expect(await readdir(f.stageRoot)).toEqual([]);
    await expect(readdir(f.auditDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stops when the reviewed source changes during staging", async () => {
    const f = await fixture();
    const mocked = vi.mocked(digestPrivateFile);
    const digest = mocked.getMockImplementation()!;
    let reads = 0;
    mocked.mockImplementation(async (directory, path) => {
      const hash = await digest(directory, path);
      if (++reads === 3) appendFileSync(f.sourcePath, "\n");
      return hash;
    });
    await expect(finishPiWash(f.input)).rejects.toThrow(/source changed/);
    expect(await readdir(f.sessionDir)).toEqual([basename(f.sourcePath)]);
    expect(await readdir(f.stageRoot)).toEqual([]);
  });
});
