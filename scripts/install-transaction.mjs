import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  cp,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

const previewFiles = [
  "LICENSE",
  "SKILL.md",
  "bundle.json",
  "package.json",
  "runtime/cli/bin.js",
  "runtime/session-discovery/preview.js",
  "scripts/run.mjs",
];
const previewEntries = [
  ...previewFiles,
  "SHA256SUMS",
  "runtime",
  "runtime/cli",
  "runtime/session-discovery",
  "scripts",
].sort();
const guardName = "guard-v1";
const pendingName = "pending-v1";
const archiveName = /^install-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const preparationName = /^prepare-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const identity = ({ dev, ino }) => `${dev}:${ino}`;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function entry(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function directory(path) {
  const info = await entry(path);
  if (info && !info.isDirectory()) throw new Error(`refusing symlink or non-directory: ${path}`);
  return info;
}

function owned(info, mode) {
  return info.uid === BigInt(process.getuid()) && (info.mode & mode) === 0n;
}

async function inventory(root, device, preview = false) {
  const info = await directory(root);
  if (!info) return null;
  const entries = new Map();
  async function walk(relative) {
    for (const name of (await readdir(join(root, relative))).sort()) {
      const key = relative ? `${relative}/${name}` : name;
      const path = join(root, key);
      const child = await entry(path);
      if (
        !child ||
        child.dev !== device ||
        (!child.isDirectory() && !child.isFile()) ||
        (child.isFile() && child.nlink !== 1n)
      ) {
        throw new Error(`unsafe inventory entry: ${path}`);
      }
      if (preview && !previewEntries.includes(key))
        throw new Error(`unexpected preview entry: ${path}`);
      const mode = Number(child.mode);
      if (child.isDirectory()) {
        entries.set(key, [mode, null]);
        await walk(key);
      } else {
        entries.set(key, [mode, hash(await readFile(path))]);
      }
    }
  }
  if (info.dev !== device) throw new Error(`inventory is on a different filesystem: ${root}`);
  await walk("");
  if (preview) {
    if (
      !same([...entries.keys()].sort(), previewEntries) ||
      ![...previewFiles, "SHA256SUMS"].every((name) => entries.get(name)[1] !== null) ||
      !["runtime", "runtime/cli", "runtime/session-discovery", "scripts"].every(
        (name) => entries.get(name)[1] === null,
      )
    ) {
      throw new Error(`incomplete or invalid preview inventory: ${root}`);
    }
    const checksums = previewFiles.map((name) => `${entries.get(name)[1]}  ${name}\n`).join("");
    if (hash(checksums) !== entries.get("SHA256SUMS")[1]) {
      throw new Error(`preview checksum mismatch: ${root}`);
    }
    const manifest = JSON.parse(await readFile(join(root, "bundle.json"), "utf8"));
    if (
      manifest.name !== "wash" ||
      manifest.artifact_kind !== "claude-code-skill" ||
      manifest.profile !== "preview-only"
    ) {
      throw new Error(`expected a preview-only Wash bundle: ${root}`);
    }
  }
  return { id: identity(info), digest: hash(JSON.stringify([Number(info.mode), ...entries])) };
}

// The child locks the open file description it shares with Node. Node keeps
// that description open across awaits, and the kernel releases it on exit.
// Darwin's fstatfs layout below uses 64-bit inode types.
const darwinGuard = `
import ctypes as c
import errno
import fcntl
import os
import stat
import sys
from contextlib import ExitStack

lib = c.CDLL(None, use_errno=True)
trusted_uids = (0, os.geteuid())

class StatFS(c.Structure):
    _fields_ = [("sizes", c.c_uint32 * 2), ("counts", c.c_uint64 * 5),
                ("fsid", c.c_uint32 * 2), ("owner", c.c_uint32),
                ("type", c.c_uint32), ("flags", c.c_uint32),
                ("subtype", c.c_uint32), ("name", c.c_char * 16),
                ("paths", c.c_char * 2048), ("reserved", c.c_uint32 * 8)]

# Intel macOS exports the 64-bit-inode symbol with a suffix.
statfs = getattr(lib, "fstatfs$INODE64", lib.fstatfs)

def filesystem(fd, path):
    fs = StatFS()
    if (statfs(fd, c.byref(fs))
        or not fs.flags & 0x1000  # MNT_LOCAL
        or fs.flags & 0x00200000  # MNT_IGNORE_OWNERSHIP
        or fs.owner not in trusted_uids):
        sys.exit(f"installer path must be on a trusted local filesystem with ownership enabled: {path}")
    return fs.name

lib.acl_get_fd_np.argtypes = (c.c_int, c.c_int)
lib.acl_get_fd_np.restype = c.c_void_p
lib.acl_get_entry.argtypes = (c.c_void_p, c.c_int, c.POINTER(c.c_void_p))
lib.acl_get_tag_type.argtypes = (c.c_void_p, c.POINTER(c.c_int))
lib.acl_free.argtypes = (c.c_void_p,)

def check_acl(fd, path):
    error = f"installer paths must be protected from access granted by ACLs: {path}"
    acl = lib.acl_get_fd_np(fd, 0x100)  # ACL_TYPE_EXTENDED
    if not acl:
        if c.get_errno() != errno.ENOENT:  # no extended ACL
            sys.exit(error)
        return
    try:
        entry = c.c_void_p()
        entry_id = 0  # ACL_FIRST_ENTRY
        while lib.acl_get_entry(acl, entry_id, c.byref(entry)) == 0:
            tag = c.c_int()
            if lib.acl_get_tag_type(entry, c.byref(tag)) or tag.value == 1:  # ALLOW
                sys.exit(error)
            entry_id = -1  # ACL_NEXT_ENTRY
        if c.get_errno() != errno.EINVAL:  # no more entries
            sys.exit(error)
    finally:
        lib.acl_free(acl)

def identity(info):
    return f"{info.st_dev}:{info.st_ino}"

def pin(stack, path, expected):
    parent = None
    chain = []
    current = ""
    for name in ["/", *filter(None, path.split("/"))]:
        current = os.path.join(current, name)
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        # In a root-owned sticky directory, only trusted owners can replace
        # a child whose ownership is verified at the next step.
        if info.st_uid not in trusted_uids or (
            info.st_mode & 0o022 and not (info.st_uid == 0 and info.st_mode & stat.S_ISVTX)
        ):
            sys.exit(f"unsafe installer ancestry at {current}")
        filesystem(fd, current)
        check_acl(fd, current)
        chain.append((name, fd, identity(info)))
        parent = fd
    if chain[-1][2] != expected:
        sys.exit(f"installer directory identity changed: {path}")
    return chain

def revalidate(chain, path):
    parent = None
    for name, fd, expected in chain:
        if identity(os.stat(name, dir_fd=parent, follow_symlinks=False)) != expected:
            sys.exit(f"installer ancestry identity changed: {path}")
        parent = fd
    return parent

def main():
    operation = sys.argv[1]
    if operation == "lock":
        path = sys.argv[2]
        if filesystem(3, path) != b"apfs":
            sys.exit(74)
        try:
            fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit(75)
        check_acl(3, path)
        return
    with ExitStack() as stack:
        if operation in ("check", "check-apfs"):
            path, expected = sys.argv[2:]
            chain = pin(stack, path, expected)
            revalidate(chain, path)
            if operation == "check-apfs" and filesystem(chain[-1][1], path) != b"apfs":
                sys.exit(f"installer destination must be on local APFS: {path}")
        elif operation == "move":
            source, target, expected, from_id, to_id = sys.argv[2:]
            from_dir, from_name = os.path.split(source)
            to_dir, to_name = os.path.split(target)
            from_chain = pin(stack, from_dir, from_id)
            to_chain = pin(stack, to_dir, to_id)
            from_fd = revalidate(from_chain, from_dir)
            to_fd = revalidate(to_chain, to_dir)
            info = os.stat(from_name, dir_fd=from_fd, follow_symlinks=False)
            if not stat.S_ISDIR(info.st_mode) or identity(info) != expected:
                sys.exit(f"installer move source identity changed: {source}")
            # RENAME_EXCL prevents replacing even an empty directory that appears.
            lib.renameatx_np.argtypes = (c.c_int, c.c_char_p, c.c_int, c.c_char_p, c.c_uint)
            if lib.renameatx_np(from_fd, os.fsencode(from_name), to_fd, os.fsencode(to_name), 4):
                sys.exit(os.strerror(c.get_errno()))
        else:
            sys.exit("unknown installer guard operation")

try:
    main()
except OSError as error:
    sys.exit(str(error))
`;

function guardCall(fd, operation, ...args) {
  return spawnSync("/usr/bin/python3", ["-I", "-S", "-c", darwinGuard, operation, ...args], {
    stdio: ["ignore", "pipe", "pipe", fd ?? "ignore"],
    encoding: "utf8",
    timeout: 10000,
    killSignal: "SIGKILL",
  });
}

export function protectDirectory(path, info, mask = 0o022n, requireApfs = true) {
  if (!info || !owned(info, mask)) {
    throw new Error(
      `installer paths must be owned by you and protected from other writers: ${path}`,
    );
  }
  const result = guardCall(null, requireApfs ? "check-apfs" : "check", path, identity(info));
  if (result.status !== 0)
    throw new Error(result.stderr?.trim() || `safe installer guard unavailable at ${path}`, {
      cause: result.error,
    });
}

function oldLock(path) {
  return new Error(
    `unrecognized installer lock at ${path}; check for an older installer and have the scope reviewed before changing it`,
  );
}

async function acquire(support, device) {
  const path = join(support, guardName);
  const bridge = join(support, "lock");
  const initial = await entry(path);
  const marker = await entry(bridge);
  if (marker && (!initial || !marker.isFile() || identity(marker) !== identity(initial))) {
    throw oldLock(bridge);
  }
  if (initial && (!initial.isFile() || !owned(initial, 0o077n) || initial.size !== 0n)) {
    throw new Error(`unsafe installer guard: ${path}`);
  }
  const fd = await open(
    path,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const info = await fd.stat({ bigint: true });
    if (!info.isFile() || !owned(info, 0o077n) || info.dev !== device || info.size !== 0n) {
      throw new Error(`unsafe installer guard: ${path}`);
    }
    const result = guardCall(fd.fd, "lock", path);
    if (result.status === 75) throw new Error(`installer is busy at ${support}`);
    if (result.status !== 0) {
      throw new Error(
        result.stderr?.trim() ||
          `safe installer guard unavailable at ${support}; local APFS and working /usr/bin/python3 are required`,
        { cause: result.error },
      );
    }
    const named = await entry(path);
    const existing = await entry(bridge);
    if (existing && identity(existing) !== identity(info)) throw oldLock(bridge);
    if (!named || identity(named) !== identity(info) || named.nlink !== (existing ? 2n : 1n)) {
      throw new Error(`installer guard changed or has unexpected links: ${path}`);
    }
    // The previous installer uses mkdir(lock). A hard link is created atomically
    // and proves ownership after interruption without an unmarked mkdir window.
    return {
      existing: !!existing,
      async bridge() {
        if (existing) return;
        try {
          await link(path, bridge);
        } catch (error) {
          if (error.code === "EEXIST") throw oldLock(bridge);
          throw error;
        }
      },
      async clear() {
        const marker = await entry(bridge);
        if (!marker || identity(marker) !== identity(info)) throw oldLock(bridge);
        await unlink(bridge);
      },
      move(from, to, source, fromParent, toParent) {
        const result = guardCall(fd.fd, "move", from, to, source, fromParent, toParent);
        if (result.status !== 0) {
          const detail = result.error ?? (result.stderr?.trim() || "installer guard failed");
          throw new Error(`cannot move ${from} to ${to}: ${detail}`);
        }
      },
      close: () => fd.close(),
    };
  } catch (error) {
    await fd.close();
    throw error;
  }
}

function replaceable(target, present, force) {
  if (present && !force) throw new Error(`${target} exists; pass --force to replace it safely`);
}

async function buildInventory(source) {
  const sourceInfo = await directory(source);
  if (!sourceInfo)
    throw new Error(`preview bundle missing at ${source}; build it before installing`);
  return inventory(source, sourceInfo.dev, true);
}

async function stage(source, staged, device, expected) {
  await cp(source, staged, {
    recursive: true,
    errorOnExist: true,
    force: false,
    mode: constants.COPYFILE_EXCL,
  });
  const result = await inventory(staged, device, true);
  if (result.digest !== expected.digest)
    throw new Error(`staged preview differs from the build: ${staged}`);
  return result;
}

function validFingerprint(value) {
  return (
    value &&
    typeof value.id === "string" &&
    /^\d+:\d+$/.test(value.id) &&
    typeof value.digest === "string" &&
    /^[0-9a-f]{64}$/.test(value.digest) &&
    Object.keys(value).length === 2
  );
}

async function inspect({ scope, target, skillsInfo, supportInfo, pending, staged, previous }) {
  const tx = await directory(pending);
  if (!tx || !owned(tx, 0o077n) || tx.dev !== supportInfo.dev) {
    throw new Error(`unsafe transaction directory: ${pending}`);
  }
  protectDirectory(pending, tx, 0o077n);
  const journal = join(pending, "journal.json");
  const info = await entry(journal);
  if (
    !info?.isFile() ||
    !owned(info, 0o077n) ||
    info.nlink !== 1n ||
    info.dev !== tx.dev ||
    info.size > 8192n
  )
    throw new Error(`missing or unsafe journal: ${journal}`);
  const record = JSON.parse(await readFile(journal, "utf8"));
  if (
    record?.version !== 1 ||
    record.scope !== scope ||
    record.target !== target ||
    record.skills !== identity(skillsInfo) ||
    record.support !== identity(supportInfo) ||
    record.transaction !== identity(tx) ||
    !validFingerprint(record.preview) ||
    !(record.previous === null || validFingerprint(record.previous)) ||
    record.preview.id === record.previous?.id ||
    typeof record.archive !== "string" ||
    !archiveName.test(record.archive) ||
    Object.keys(record).length !== 9
  )
    throw new Error(`invalid or mismatched journal: ${journal}`);

  const names = await readdir(pending);
  if (names.some((name) => !["journal.json", "staged", "previous"].includes(name))) {
    throw new Error(`unexpected files in transaction: ${pending}`);
  }
  const activeInfo = await directory(target);
  const activeIsPreview = activeInfo && identity(activeInfo) === record.preview.id;
  if (activeInfo && !activeIsPreview && identity(activeInfo) !== record.previous?.id) {
    throw new Error(`unrecognized active installation at ${target}; review ${pending}`);
  }
  for (const [path, expected] of [
    [staged, record.preview],
    [previous, record.previous],
  ]) {
    const info = await directory(path);
    if (info && identity(info) !== expected?.id) {
      throw new Error(`unrecognized transaction entry at ${path}`);
    }
  }
  const [active, next, saved] = await Promise.all([
    inventory(target, tx.dev, activeIsPreview),
    inventory(staged, tx.dev, true),
    inventory(previous, tx.dev),
  ]);
  if (same(active, record.preview) && next === null && same(saved, record.previous)) {
    return { state: "promoted", record };
  }
  if (same(next, record.preview)) {
    if (active === null && same(saved, record.previous)) return { state: "ready", record };
    if (record.previous && same(active, record.previous) && saved === null) {
      return { state: "original", record };
    }
  }
  throw new Error(
    `irreconcilable transaction at ${pending}; review active, staged and previous installations`,
  );
}

async function checkSupport(support, supportInfo, interrupted) {
  const preparations = [];
  for (const name of await readdir(support)) {
    if ([guardName, pendingName, "lock"].includes(name)) continue;
    const path = join(support, name);
    if (preparationName.test(name)) {
      const info = await directory(path);
      if (
        info?.dev === supportInfo.dev &&
        (!interrupted || identity(info) !== identity(interrupted))
      ) {
        protectDirectory(path, info, 0o077n);
        const entries = await readdir(path);
        // Only the canonical pending name can hold a moved active installation.
        // A preparation may contain a partial copy or journal after SIGKILL.
        // The copy can be interrupted before it applies the source directory mode.
        if (entries.every((entry) => entry === "staged" || entry === "journal.json")) {
          const staged = await directory(join(path, "staged"));
          const journal = await entry(join(path, "journal.json"));
          if (
            (!staged || (staged.dev === info.dev && owned(staged, 0n))) &&
            (!journal ||
              (staged &&
                journal.isFile() &&
                journal.dev === info.dev &&
                journal.nlink === 1n &&
                owned(journal, 0o077n) &&
                journal.size <= 8192n))
          ) {
            preparations.push(path);
            continue;
          }
        }
      }
    }
    if (
      /^install-[a-zA-Z0-9]{6}$/.test(name) &&
      (await directory(path)) &&
      same(await readdir(path), ["previous"]) &&
      (await directory(join(path, "previous")))
    )
      continue;
    if (archiveName.test(name) && (await directory(path))) {
      const entries = (await readdir(path)).sort();
      if (
        (same(entries, ["journal.json"]) || same(entries, ["journal.json", "previous"])) &&
        (await entry(join(path, "journal.json")))?.isFile() &&
        (entries.length === 1 || (await directory(join(path, "previous"))))
      )
        continue;
    }
    throw new Error(`unexpected installer state at ${path}; review the selected scope`);
  }
  for (const path of preparations) {
    process.stderr.write(
      `install-skill: interrupted preparation retained outside skill discovery at ${path}\n`,
    );
  }
}

export async function installTransaction(options) {
  const { scope, target, skillsInfo, support, supportInfo, source, force, recover } = options;
  const pending = join(support, pendingName);
  const staged = join(pending, "staged");
  const previous = join(pending, "previous");
  const paths = { ...options, pending, staged, previous };
  const guard = await acquire(support, supportInfo.dev);
  try {
    const interrupted = await entry(pending);
    await checkSupport(support, supportInfo, interrupted);
    if (interrupted && !guard.existing)
      throw new Error(`transaction has no recognized guard marker: ${pending}`);
    if (interrupted && !recover) {
      throw new Error(
        `interrupted transaction at ${pending}; run node scripts/install-skill.mjs recover with the same scope options`,
      );
    }
    let record;
    let state;
    if (interrupted) {
      ({ record, state } = await inspect(paths));
    } else if (recover) {
      await directory(target);
      if (guard.existing) await guard.clear();
      return null;
    } else {
      await guard.bridge();
      try {
        replaceable(target, await directory(target), force);
        const expected = await buildInventory(source);
        const prior = await inventory(target, supportInfo.dev);
        const preparation = join(support, `prepare-${randomUUID()}`);
        await mkdir(preparation, { mode: 0o700 });
        const tx = await directory(preparation);
        protectDirectory(preparation, tx, 0o077n);
        const preview = await stage(source, join(preparation, "staged"), tx.dev, expected);
        record = {
          version: 1,
          scope,
          target,
          skills: identity(skillsInfo),
          support: identity(supportInfo),
          transaction: identity(tx),
          preview,
          previous: prior,
          archive: `install-${randomUUID()}`,
        };
        await writeFile(join(preparation, "journal.json"), JSON.stringify(record), {
          flag: "wx",
          mode: 0o600,
        });
        guard.move(preparation, pending, record.transaction, record.support, record.support);
      } catch (error) {
        if (!(await entry(pending))) await guard.clear();
        throw error;
      }
      ({ record, state } = await inspect(paths));
    }
    const parents = {
      [dirname(target)]: record.skills,
      [support]: record.support,
      [pending]: record.transaction,
    };
    const move = (from, to, id) =>
      guard.move(from, to, id, parents[dirname(from)], parents[dirname(to)]);
    const archive = join(support, record.archive);
    if (await entry(archive)) throw new Error(`transaction archive already exists: ${archive}`);
    if (state === "original") move(target, previous, record.previous.id);
    if (state !== "promoted") {
      try {
        move(staged, target, record.preview.id);
      } catch (error) {
        // A caught promotion failure preserves the original when we can prove
        // the names are still ours. Recovery always goes forward instead.
        if (!recover && state === "original") {
          try {
            if ((await inspect(paths)).state !== "ready")
              throw new Error(`rollback state changed at ${pending}`, { cause: error });
            move(previous, target, record.previous.id);
            const aborted = join(support, `aborted-${randomUUID()}`);
            move(pending, aborted, record.transaction);
            await rm(aborted, { recursive: true });
            await guard.clear();
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              `rollback incomplete; review ${pending}`,
              { cause: rollbackError },
            );
          }
        }
        throw error;
      }
    }
    if ((await inspect(paths)).state !== "promoted")
      throw new Error(`promotion incomplete at ${pending}`);
    move(pending, archive, record.transaction);
    await guard.clear();
    return record.previous
      ? `${target}\nprevious installation retained at ${join(archive, "previous")}`
      : target;
  } finally {
    await guard.close();
  }
}
