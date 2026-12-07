import { constants, linkSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdtemp,
  open as openFile,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { digestPrivateFile, resolvePrivateDirectory } from "../private-state/index.js";
import {
  commitNativeSuccessAudit,
  nativePlanSha256,
  type NativeAuditBinding,
  type NativeAuditPlan,
} from "../wash-audit/index.js";
import {
  sessionReadback,
  type ExpectedPrefix,
  type OpenSession,
  type snapshotSession,
} from "./session.js";

export { nativePlanSha256 };

const { digest, identifier, parseSession, persistedReviewRefusal, sessionBytes } = sessionReadback;

async function stageCandidate(
  snapshot: Awaited<ReturnType<typeof snapshotSession>>,
  stage: string,
  open: OpenSession,
  cut: string,
  message: string,
  remember: (path: string) => Promise<void>,
) {
  if (snapshot.publicationRefusal)
    throw new Error(`Wash preview only: ${snapshot.publicationRefusal}`);
  const copy = join(stage, "snapshot.jsonl");
  await writeFile(copy, snapshot.bytes, { flag: "wx", mode: 0o600 });
  await remember(copy);
  const source = open(copy, stage);
  if (
    source.getSessionId() !== snapshot.sourceId ||
    digest(await sessionBytes(copy)) !== snapshot.revision ||
    !isDeepStrictEqual(source.getBranch(snapshot.leaf), snapshot.source.getBranch(snapshot.leaf))
  )
    throw new Error("Pi staged snapshot does not match the reviewed source");
  const path = source.createBranchedSession(cut);
  if (!path || dirname(path) !== stage || resolve(path) !== path || path === copy)
    throw new Error("Pi did not create a candidate in the private stage");
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.())
    throw new Error("Pi candidate is not a private regular file");
  await chmod(path, 0o600);
  const correctionId = source.appendMessage({
    role: "user",
    content: message,
    timestamp: Date.now(),
  });
  // Native branching records the private snapshot as parent. Remove only this
  // header field, preserving native entries verbatim, then reopen the candidate.
  const bytes = await sessionBytes(path);
  const { header } = parseSession(bytes);
  if (Object.hasOwn(header, "parentSession")) {
    if (Reflect.get(header, "parentSession") !== copy)
      throw new Error("Pi candidate has unexpected native lineage");
    const withoutParent = { ...header };
    Reflect.deleteProperty(withoutParent, "parentSession");
    const handle = await openFile(
      path,
      constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
    );
    try {
      await handle.writeFile(
        Buffer.concat([
          Buffer.from(JSON.stringify(withoutParent)),
          bytes.subarray(bytes.indexOf(10)),
        ]),
      );
    } finally {
      await handle.close();
    }
  }
  await remember(path);
  return { path, id: source.getSessionId(), correctionId };
}

type Candidate = Awaited<ReturnType<typeof stageCandidate>>;

async function verifyCandidate(
  open: OpenSession,
  candidate: Candidate,
  expected: ExpectedPrefix,
  sourceId: string,
  correction: string,
) {
  const bytes = await sessionBytes(candidate.path);
  const raw = parseSession(bytes);
  const loaded = open(candidate.path);
  const leaf = loaded.getBranch().at(-1);
  const entries = loaded.getBranch();
  const validTree =
    loaded.getEntries().length === entries.length &&
    entries.every((e, i) => e.parentId === (entries[i - 1]?.id ?? null));
  const { messages, ...settings } = loaded.buildSessionContext();
  const { messages: expectedMessages, ...expectedSettings } = expected.context;
  const last = messages.at(-1);
  if (
    !identifier.test(candidate.id) ||
    candidate.id === sourceId ||
    raw.header.id !== candidate.id ||
    Object.hasOwn(raw.header, "parentSession") ||
    persistedReviewRefusal(raw.header, raw.entries) !== undefined ||
    loaded.getSessionId() !== candidate.id ||
    loaded.getHeader()?.version !== 3 ||
    raw.header.cwd !== expected.cwd ||
    loaded.getHeader()?.cwd !== expected.cwd ||
    !isDeepStrictEqual(loaded.getEntries(), raw.entries) ||
    !bytes.equals(await sessionBytes(candidate.path)) ||
    !validTree ||
    leaf?.id !== candidate.correctionId ||
    leaf.type !== "message" ||
    leaf.message?.role !== "user" ||
    leaf.message.content !== correction ||
    !isDeepStrictEqual(entries.slice(0, -1), expected.entries) ||
    !isDeepStrictEqual(settings, expectedSettings) ||
    !isDeepStrictEqual(messages.slice(0, -1), expectedMessages) ||
    last?.role !== "user" ||
    last.content !== correction
  ) {
    throw new Error("Pi candidate did not reopen with the approved prefix and exact user message");
  }
  return { ...candidate, method: "pi-session-manager", sha256: digest(bytes) } as const;
}

// The digest is an audit identifier. Only this in-process callback can consume approval.
type ConsumeApproval = (plan: NativeAuditPlan) => NativeAuditBinding["approval"] | undefined;

type Identity = { dev: bigint; ino: bigint };
const sameInode = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

const systemGit = { trustedSystemGit: true } as const;

function assertDisjointNativeStorage(sessionDir: string, appDir: string) {
  const windows =
    process.platform === "win32" ||
    (!isAbsolute(sessionDir) &&
      !isAbsolute(appDir) &&
      win32.isAbsolute(sessionDir) &&
      win32.isAbsolute(appDir));
  const stageRoot = windows ? win32.join(appDir, "wash-stage") : join(appDir, "wash-stage");
  let sessionPath = sessionDir;
  let stagePath = stageRoot;
  if (
    !(windows ? win32.isAbsolute(sessionPath) : isAbsolute(sessionPath)) ||
    !(windows ? win32.isAbsolute(stagePath) : isAbsolute(stagePath))
  )
    throw new Error("Wash private storage: stage and session directory must share a filesystem");
  if (windows) {
    sessionPath = win32.toNamespacedPath(win32.normalize(sessionPath));
    stagePath = win32.toNamespacedPath(win32.normalize(stagePath));
    const sessionDrive = /^\\\\\?\\([a-z]:)\\/i.exec(sessionPath);
    const stageDrive = /^\\\\\?\\([a-z]:)\\/i.exec(stagePath);
    const sessionUnc = /^\\\\\?\\unc\\([^\\]+)\\([^\\]+)(?:\\|$)/i.exec(sessionPath);
    const stageUnc = /^\\\\\?\\unc\\([^\\]+)\\([^\\]+)(?:\\|$)/i.exec(stagePath);
    const sessionVolume = sessionDrive
      ? `drive:${sessionDrive[1]!.toLowerCase()}`
      : sessionUnc
        ? `unc:${sessionUnc[1]!.toLowerCase()}\\${sessionUnc[2]!.toLowerCase()}`
        : undefined;
    const stageVolume = stageDrive
      ? `drive:${stageDrive[1]!.toLowerCase()}`
      : stageUnc
        ? `unc:${stageUnc[1]!.toLowerCase()}\\${stageUnc[2]!.toLowerCase()}`
        : undefined;
    if (!sessionVolume || !stageVolume || sessionVolume !== stageVolume)
      throw new Error("Wash private storage: stage and session directory must share a filesystem");
  }
  const fromSession = windows
    ? win32.relative(sessionPath, stagePath)
    : relative(sessionPath, stagePath);
  const fromStage = windows
    ? win32.relative(stagePath, sessionPath)
    : relative(stagePath, sessionPath);
  if (windows ? win32.isAbsolute(fromSession) : isAbsolute(fromSession))
    throw new Error("Wash private storage: stage and session directory must share a filesystem");
  const separator = windows ? win32.sep : sep;
  if (
    !fromSession ||
    (fromSession !== ".." && !fromSession.startsWith(`..${separator}`)) ||
    (fromStage !== ".." && !fromStage.startsWith(`..${separator}`))
  )
    throw new Error("Wash private storage: staging and session directories overlap");
  return stageRoot;
}

export async function preflightPiStorage(workspace: string, dir: string, agentDir: string) {
  const sessionDir = await resolvePrivateDirectory(dir, { ...systemGit, disjointFrom: workspace });
  const appDir = await resolvePrivateDirectory(agentDir, { ...systemGit, disjointFrom: workspace });
  const stageRoot = assertDisjointNativeStorage(sessionDir, appDir);
  // Do not create anything during preview. A future stage must be a sibling of
  // discovery, not inside the active session directory or on a different volume.
  const stageInfo = await lstat(stageRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const discovery = await lstat(join(appDir, "sessions")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (discovery && !discovery.isDirectory())
    throw new Error("Wash private storage: default Pi session directory is not a real directory");
  if (stageInfo)
    await resolvePrivateDirectory(stageRoot, { ...systemGit, disjointFrom: sessionDir });
  if ((stageInfo ?? (await lstat(appDir))).dev !== (await lstat(sessionDir)).dev)
    throw new Error("Wash private storage: stage and session directory must share a filesystem");
  return { sessionDir, appDir, stageRoot };
}

export async function finishPiWash(input: {
  snapshot: Awaited<ReturnType<typeof snapshotSession>>;
  prefix: ExpectedPrefix;
  plan: NativeAuditPlan;
  consumeApproval: ConsumeApproval;
  open: OpenSession;
  agentDir: string;
  assertCurrent(): Promise<void>;
  checkAuthority(): void;
  cleanupWarning(): void;
}): Promise<string> {
  const { snapshot, prefix, plan, open, agentDir, assertCurrent } = input;
  if (snapshot.publicationRefusal)
    throw new Error(`Wash preview only: ${snapshot.publicationRefusal}`);
  if (process.platform === "win32" || typeof process.getuid !== "function")
    throw new Error("Wash publication requires POSIX ownership evidence");
  const approval = input.consumeApproval(plan);
  if (
    !approval ||
    approval.planSha256 !== nativePlanSha256(plan) ||
    plan.sourceId !== snapshot.sourceId ||
    plan.sourceRevision !== snapshot.revision ||
    plan.workspace !== snapshot.workspace ||
    plan.branchId !== snapshot.leaf ||
    prefix.entries.at(-1)?.id !== plan.cutId ||
    (await realpath(prefix.cwd)) !== plan.workspace
  )
    throw new Error("Wash approval is absent, already used, or for a different plan");
  await assertCurrent();
  const {
    sessionDir,
    appDir,
    stageRoot: stagePath,
  } = await preflightPiStorage(plan.workspace, snapshot.dir, agentDir);
  const stageRoot = await resolvePrivateDirectory(stagePath, {
    ...systemGit,
    create: true,
    disjointFrom: sessionDir,
  });
  if ((await lstat(stageRoot)).dev !== (await lstat(sessionDir)).dev)
    throw new Error("Wash private storage: stage and session directory must share a filesystem");
  await assertCurrent();
  const stage = await mkdtemp(join(stageRoot, ".wash-pi-"));
  const stageIdentity = await lstat(stage, { bigint: true });
  const owned = new Map<string, { identity: Identity; sha256: string }>();
  const remember = async (path: string) => {
    const identity = await lstat(path, { bigint: true });
    const sha256 = await digestPrivateFile(stage, path);
    if (!sameInode(identity, await lstat(path, { bigint: true })))
      throw new Error("Wash staged artifact changed unexpectedly");
    owned.set(path, { identity, sha256 });
  };
  const assertOwned = async (
    path: string,
    directory: string,
    identity: Identity,
    sha256: string,
  ) => {
    if (
      !sameInode(identity, await lstat(path, { bigint: true })) ||
      (await digestPrivateFile(directory, path)) !== sha256 ||
      !sameInode(identity, await lstat(path, { bigint: true }))
    )
      throw new Error("Wash artifact changed unexpectedly");
  };
  try {
    await resolvePrivateDirectory(stage, { ...systemGit, disjointFrom: sessionDir });
    await assertCurrent();
    const candidate = await stageCandidate(
      snapshot,
      stage,
      open,
      plan.cutId,
      plan.message,
      remember,
    );
    const verified = await verifyCandidate(open, candidate, prefix, plan.sourceId, plan.message);
    const identity = owned.get(verified.path)!.identity;
    const publishedPath = join(sessionDir, basename(verified.path));
    await resolvePrivateDirectory(sessionDir, { ...systemGit, disjointFrom: plan.workspace });
    await resolvePrivateDirectory(stage, { ...systemGit, disjointFrom: sessionDir });
    await assertOwned(verified.path, stage, identity, verified.sha256);
    await assertCurrent();
    // No overwrite and no cross-filesystem fallback. This is the visibility boundary.
    input.checkAuthority();
    linkSync(verified.path, publishedPath);
    try {
      await assertOwned(publishedPath, sessionDir, identity, verified.sha256);
      await assertCurrent();
      await commitNativeSuccessAudit(
        {
          ...systemGit,
          auditDir: join(appDir, "wash-audits"),
          sessionDir,
          publishedPath,
          beforeCommit: assertCurrent,
          atCommit: input.checkAuthority,
        },
        {
          plan,
          approval,
          verification: {
            result: "verified",
            method: verified.method,
            planSha256: approval.planSha256,
            approvalSha256: approval.sha256,
            cloneId: verified.id,
            cloneSha256: verified.sha256,
          },
        },
      );
    } catch (error) {
      try {
        await assertOwned(publishedPath, sessionDir, identity, verified.sha256);
        await unlink(publishedPath);
      } catch (cleanup) {
        if ((cleanup as NodeJS.ErrnoException).code !== "ENOENT")
          throw new Error(
            "Wash incomplete; clone rollback could not be confirmed. No resume instruction was issued.",
          );
      }
      if (error instanceof Error && error.message.startsWith("Pi source changed")) throw error;
      throw new Error("Wash finalization failed; the clone was rolled back");
    }
    return verified.id;
  } finally {
    try {
      if (!sameInode(stageIdentity, await lstat(stage, { bigint: true })))
        throw new Error("Wash stage changed");
      let uncertain = false;
      for (const [path, { identity, sha256 }] of owned) {
        try {
          await assertOwned(path, dirname(path), identity, sha256);
          await unlink(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") uncertain = true;
        }
      }
      // Non-recursive: unknown files are never deleted, even within this private stage.
      if (uncertain || !sameInode(stageIdentity, await lstat(stage, { bigint: true })))
        throw new Error("Wash stage cleanup uncertain");
      await rmdir(stage);
    } catch {
      try {
        input.cleanupWarning();
      } catch {
        /* UI failure cannot undo a commit. */
      }
    }
  }
}
