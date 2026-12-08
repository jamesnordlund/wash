import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, win32 } from "node:path";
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

  it("preflights sibling storage without creating a stage", async () => {
    const f = await fixture();
    await expect(preflightPiStorage(f.cwd, f.sessionDir, f.agentDir)).resolves.toEqual({
      sessionDir: f.sessionDir,
      appDir: f.agentDir,
      stageRoot: f.stageRoot,
    });
    await expect(readdir(f.stageRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects equal and ancestor/descendant storage without creating a stage", async () => {
    const f = await fixture();

    const equalAgent = join(f.root, "equal-agent");
    const equalStage = join(equalAgent, "wash-stage");
    await mkdir(equalAgent, { mode: 0o700 });
    await mkdir(equalStage, { mode: 0o700 });
    await expect(preflightPiStorage(f.cwd, equalStage, equalAgent)).rejects.toThrow(/overlap/);
    expect(await readdir(equalStage)).toEqual([]);

    await expect(preflightPiStorage(f.cwd, f.sessionDir, f.sessionDir)).rejects.toThrow(/overlap/);
    await expect(readdir(join(f.sessionDir, "wash-stage"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const parentAgent = join(f.root, "parent-agent");
    const parentStage = join(parentAgent, "wash-stage");
    const childSession = join(parentStage, "sessions");
    await mkdir(parentAgent, { mode: 0o700 });
    await mkdir(parentStage, { mode: 0o700 });
    await mkdir(childSession, { mode: 0o700 });
    await expect(preflightPiStorage(f.cwd, childSession, parentAgent)).rejects.toThrow(/overlap/);
    expect(await readdir(parentStage)).toEqual(["sessions"]);
    expect(await readdir(childSession)).toEqual([]);
  });

  it.each([
    ["normal drives", "C:\\sessions", "D:\\agent", /share a filesystem/],
    [
      "distinct UNC shares",
      "\\\\server\\sessions\\private",
      "\\\\server\\staging\\agent",
      /share a filesystem/,
    ],
    ["namespaced drives", "\\\\?\\C:\\sessions", "\\\\?\\D:\\agent", /share a filesystem/],
    [
      "namespaced UNC shares",
      "\\\\?\\UNC\\server\\sessions\\private",
      "\\\\?\\UNC\\server\\staging\\agent",
      /share a filesystem/,
    ],
    [
      "equivalent drive namespaces",
      "C:\\agent\\wash-stage\\sessions",
      "\\\\?\\c:\\agent",
      /overlap/,
    ],
    [
      "equivalent UNC namespaces",
      "\\\\server\\share\\agent\\wash-stage\\sessions",
      "\\\\?\\UNC\\SERVER\\SHARE\\agent",
      /overlap/,
    ],
    [
      "unknown namespaced volumes",
      "\\\\?\\Volume{11111111-1111-1111-1111-111111111111}\\sessions",
      "\\\\?\\Volume{11111111-1111-1111-1111-111111111111}\\agent",
      /share a filesystem/,
    ],
  ])(
    "rejects Windows %s before native filesystem checks",
    async (_name, sessionDir, agentDir, error) => {
      expect(win32.isAbsolute(sessionDir)).toBe(true);
      expect(win32.isAbsolute(agentDir)).toBe(true);
      vi.mocked(resolvePrivateDirectory)
        .mockImplementationOnce(async () => sessionDir)
        .mockImplementationOnce(async () => agentDir);

      await expect(preflightPiStorage("C:\\workspace", sessionDir, agentDir)).rejects.toThrow(
        error,
      );
      expect(resolvePrivateDirectory).toHaveBeenCalledTimes(2);
    },
  );

  it("rejects a different native volume without creating a stage", async ({ skip }) => {
    const f = await fixture();
    const sessionInfo = await lstat(f.sessionDir);
    let otherAgent: string | undefined;
    for (const base of [process.cwd(), "/dev/shm"]) {
      const info = await lstat(base).catch(() => undefined);
      if (
        !info?.isDirectory() ||
        (!isAbsolute(relative(f.sessionDir, base)) && info.dev === sessionInfo.dev)
      )
        continue;
      try {
        otherAgent = await realpath(await mkdtemp(join(base, ".wash-pi-volume-")));
        roots.push(otherAgent);
        break;
      } catch {
        // Try another existing native volume.
      }
    }
    skip(!otherAgent, "No writable second native volume is available on this host");
    const stageRoot = join(otherAgent!, "wash-stage");
    await expect(preflightPiStorage(f.cwd, f.sessionDir, otherAgent!)).rejects.toThrow(
      /share a filesystem/,
    );
    await expect(readdir(stageRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("requires approval before creating publication artifacts", async () => {
    const f = await fixture();
    f.input.consumeApproval = vi.fn(f.input.consumeApproval).mockReturnValue(undefined);
    const assertCurrent = vi.fn(f.input.assertCurrent);
    const open = vi.fn(f.input.open);

    if (process.platform !== "win32" && typeof process.getuid === "function") {
      await expect(finishPiWash({ ...f.input, assertCurrent, open })).rejects.toMatchObject({
        message: "Wash approval is absent, already used, or for a different plan",
      });
      expect(f.input.consumeApproval).toHaveBeenCalledOnce();
      expect(f.input.consumeApproval).toHaveBeenCalledWith(f.plan);
    } else {
      await expect(finishPiWash({ ...f.input, assertCurrent, open })).rejects.toMatchObject({
        message: "Wash publication requires POSIX ownership evidence",
      });
      expect(f.input.consumeApproval).not.toHaveBeenCalled();
    }

    expect(assertCurrent).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(resolvePrivateDirectory).not.toHaveBeenCalled();
    expect(f.input.checkAuthority).not.toHaveBeenCalled();
    expect(commitNativeSuccessAudit).not.toHaveBeenCalled();
    expect(f.cleanupWarning).not.toHaveBeenCalled();
    expect(await readdir(f.agentDir)).toEqual([]);
    await expect(readdir(f.stageRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(f.auditDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(f.sessionDir)).toEqual([basename(f.sourcePath)]);
    await expect(lstat(join(f.sessionDir, "clone.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(f.sourcePath, "utf8")).toBe(f.original);
    expect(f.active.getSessionFile()).toBe(f.sourcePath);
    expect(f.active.getSessionId()).toBe(f.snapshot.sourceId);
    expect(f.active.getSessionDir()).toBe(f.snapshot.dir);
    expect(f.active.getLeafId()).toBe(f.snapshot.leaf);
    expect(f.active.getHeader()).toEqual(f.snapshot.source.getHeader());
    expect(f.active.getEntries()).toEqual(f.snapshot.source.getEntries());
    expect(f.active.getBranch()).toEqual(f.snapshot.source.getBranch());
    expect(f.active.buildSessionContext()).toEqual(f.snapshot.source.buildSessionContext());
  });

  describe.skipIf(process.platform === "win32" || typeof process.getuid !== "function")(
    "POSIX ownership publication transactions",
    () => {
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
    },
  );

  it("refuses publication before artifacts when POSIX ownership evidence is unavailable", async () => {
    const f = await fixture();
    const existing = await fixture();
    const existingStage = join(existing.stageRoot, "keep-stage");
    const stageSentinel = join(existingStage, "keep.txt");
    const auditSentinel = join(existing.auditDir, "keep.txt");
    const sessionSentinel = join(existing.sessionDir, "keep.jsonl");
    await mkdir(existingStage, { recursive: true, mode: 0o700 });
    await mkdir(existing.auditDir, { mode: 0o700 });
    await writeFile(stageSentinel, "stage sentinel");
    await writeFile(auditSentinel, "audit sentinel");
    await writeFile(sessionSentinel, "session sentinel");
    const agentBefore = (await readdir(existing.agentDir)).sort();
    const stageBefore = (await readdir(existing.stageRoot)).sort();
    const existingStageBefore = (await readdir(existingStage)).sort();
    const auditBefore = (await readdir(existing.auditDir)).sort();
    const sessionBefore = (await readdir(existing.sessionDir)).sort();
    const stageBytes = await readFile(stageSentinel);
    const auditBytes = await readFile(auditSentinel);
    const sessionBytes = await readFile(sessionSentinel);
    const consumeApproval = vi.fn(f.input.consumeApproval);
    const existingConsumeApproval = vi.fn(existing.input.consumeApproval);
    const getuid = Object.getOwnPropertyDescriptor(process, "getuid");
    if (process.platform !== "win32" && getuid)
      Object.defineProperty(process, "getuid", { ...getuid, value: undefined });
    try {
      await expect(finishPiWash({ ...f.input, consumeApproval })).rejects.toMatchObject({
        message: "Wash publication requires POSIX ownership evidence",
      });
      await expect(
        finishPiWash({ ...existing.input, consumeApproval: existingConsumeApproval }),
      ).rejects.toMatchObject({
        message: "Wash publication requires POSIX ownership evidence",
      });
    } finally {
      if (getuid) Object.defineProperty(process, "getuid", getuid);
    }

    expect(consumeApproval).not.toHaveBeenCalled();
    expect(existingConsumeApproval).not.toHaveBeenCalled();
    expect(resolvePrivateDirectory).not.toHaveBeenCalled();
    expect(f.input.checkAuthority).not.toHaveBeenCalled();
    expect(existing.input.checkAuthority).not.toHaveBeenCalled();
    expect(commitNativeSuccessAudit).not.toHaveBeenCalled();
    expect(f.cleanupWarning).not.toHaveBeenCalled();
    expect(existing.cleanupWarning).not.toHaveBeenCalled();

    expect(await readdir(f.agentDir)).toEqual([]);
    await expect(readdir(f.stageRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(f.auditDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(f.sessionDir)).toEqual([basename(f.sourcePath)]);
    await expect(lstat(join(f.sessionDir, "clone.jsonl"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(f.sourcePath, "utf8")).toBe(f.original);

    expect((await readdir(existing.agentDir)).sort()).toEqual(agentBefore);
    expect((await readdir(existing.stageRoot)).sort()).toEqual(stageBefore);
    expect((await readdir(existingStage)).sort()).toEqual(existingStageBefore);
    expect((await readdir(existing.auditDir)).sort()).toEqual(auditBefore);
    expect((await readdir(existing.sessionDir)).sort()).toEqual(sessionBefore);
    expect(await readFile(stageSentinel)).toEqual(stageBytes);
    expect(await readFile(auditSentinel)).toEqual(auditBytes);
    expect(await readFile(sessionSentinel)).toEqual(sessionBytes);
    expect(await readFile(existing.sourcePath, "utf8")).toBe(existing.original);
  });
});
