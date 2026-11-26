import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, realpath as nativeRealpath, type Stats } from "node:fs";
import { access, lstat, mkdir, open, statfs } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { assertOutsideGit } from "./git.js";

const run = promisify(execFile);
const realpath = promisify(nativeRealpath.native);
const localLinux = new Set([0xef53, 0x58465342, 0x9123683e, 0x01021994]); // ext, XFS, Btrfs, tmpfs
const commandOptions = { timeout: 3000, maxBuffer: 256 * 1024 };
const cEnv = { LC_ALL: "C" };

function userId(): number {
  const uid = process.geteuid?.();
  if (
    uid === undefined ||
    uid !== process.getuid?.() ||
    !["darwin", "linux"].includes(process.platform)
  ) {
    throw new Error("Wash private storage: user-only access cannot be verified on this platform");
  }
  return uid;
}

async function noMacAcl(path: string): Promise<void> {
  if (process.platform !== "darwin") return;
  try {
    const { stdout, stderr } = await run("/bin/ls", ["-blde", path], {
      ...commandOptions,
      env: cEnv,
    });
    // Long format emits ACL entries on subsequent lines, even when xattrs are also present.
    if (!stderr && /^[d-][rwxstST-]{9}[ @] [^\n]+\n$/.test(stdout)) return;
  } catch {
    // Cannot prove absence of an ACL.
  }
  throw new Error("Wash private storage: ACL-free access could not be verified");
}

async function assertLocalFilesystem(path: string, mounts: string): Promise<void> {
  if (process.platform === "linux") {
    // POSIX ACL grants to non-owners are bounded by the group bits on these filesystems.
    if (localLinux.has((await statfs(path)).type >>> 0)) return;
  } else {
    const { stdout, stderr } = await run("/usr/bin/stat", ["-f", "%Sd", path], {
      ...commandOptions,
      env: cEnv,
    });
    const device = stdout.trim();
    if (!stderr && /^disk\d+(?:s\d+)*$/.test(device)) {
      const entries = mounts.split("\n").filter((line) => line.startsWith(`/dev/${device} on `));
      const options =
        entries.length === 1 ? entries[0]?.match(/ \(([^()]*)\)$/)?.[1]?.split(", ") : undefined;
      if (options?.[0] === "apfs" && options.includes("local") && !options.includes("noowners"))
        return;
    }
  }
  throw new Error("Wash private storage: filesystem privacy could not be verified");
}

async function absent(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/** Test ancestry of canonical absolute paths, not string prefixes. */
function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/**
 * Resolve an explicitly supplied, absolute, normalized app-state or session directory.
 * All components must be real directories; callers must not pre-resolve untrusted aliases.
 * Only Wash-owned targets should opt into `create`; host session roots must already exist.
 * `disjointFrom`, if given, must be a previously resolved directory (e.g. a session root).
 * `readOnly` is for inspection only, not for staging or publication.
 */
export async function resolvePrivateDirectory(
  path: string,
  options: ({ create?: boolean; readOnly?: false } | { create?: false; readOnly: true }) & {
    disjointFrom?: string;
    trustedSystemGit?: boolean;
  } = {},
): Promise<string> {
  const uid = userId();
  if (!isAbsolute(path) || resolve(path) !== path || path === parse(path).root) {
    throw new Error("Wash private storage: expected an absolute normalized directory");
  }
  try {
    const mounts =
      process.platform === "darwin"
        ? (await run("/sbin/mount", [], { ...commandOptions, env: cEnv })).stdout
        : "";
    const root = parse(path).root;
    const parts = path.slice(root.length).split(sep);
    let parent = root;
    let missing: string[] = [];
    for (let i = -1; i < parts.length; i++) {
      const entry = i < 0 ? root : join(parent, parts[i]!);
      const info = await absent(entry);
      if (!info) {
        if (!options.create) throw new Error("state: required directory is missing");
        missing = parts.slice(i);
        break;
      }
      if (
        !info.isDirectory() ||
        (info.uid !== 0 && info.uid !== uid) ||
        ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)
      ) {
        throw new Error("state: unsafe directory or ancestor");
      }
      if (i === parts.length - 1 && (info.uid !== uid || (info.mode & 0o7777) !== 0o700)) {
        throw new Error("state: destination must be a user-owned private directory (0700)");
      }
      await assertLocalFilesystem(entry, mounts);
      await noMacAcl(entry);
      parent = entry;
    }
    const existing = await realpath(parent);
    const destination = join(existing, ...missing);
    if (
      options.disjointFrom &&
      (contains(options.disjointFrom, destination) || contains(destination, options.disjointFrom))
    ) {
      throw new Error("state: application state and session directories overlap");
    }
    await assertOutsideGit(existing, options.trustedSystemGit);
    await access(
      existing,
      constants.R_OK | constants.X_OK | (options.readOnly ? 0 : constants.W_OK),
    );
    if (!missing.length) return destination;
    parent = existing;
    for (const part of missing) {
      parent = join(parent, part);
      try {
        await mkdir(parent, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const info = await lstat(parent);
      if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700) {
        throw new Error("state: unsafe directory appeared during creation");
      }
      await assertLocalFilesystem(parent, mounts);
      await noMacAcl(parent);
      await assertOutsideGit(parent, options.trustedSystemGit);
      await access(parent, constants.R_OK | constants.W_OK | constants.X_OK);
    }
    return parent;
  } catch (error) {
    // Never include paths or tool stderr in user-facing diagnostics.
    if (error instanceof Error && error.message.startsWith("state: ")) {
      throw new Error(`Wash private storage: ${error.message.slice(7)}`);
    }
    if (error instanceof Error && error.message.startsWith("Wash private storage: ")) throw error;
    throw new Error("Wash private storage: directory access or filesystem evidence is unavailable");
  }
}

/** Read a bounded, owner-private regular file directly inside a checked directory. */
export async function digestPrivateFile(directory: string, path: string): Promise<string> {
  const uid = userId();
  if (dirname(path) !== directory || resolve(path) !== path) {
    throw new Error(
      "Wash private storage: published file is not directly inside the checked session directory",
    );
  }
  const unchanged = (a: Stats, b: Stats) =>
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mode === b.mode &&
    a.uid === b.uid &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs;
  try {
    const entry = await lstat(path);
    if (
      !entry.isFile() ||
      entry.uid !== uid ||
      (entry.mode & 0o7777) !== 0o600 ||
      entry.size > 32 * 1024 * 1024 ||
      !entry.size
    ) {
      throw new Error("state: published file is not a supported private regular file");
    }
    await noMacAcl(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!unchanged(entry, await file.stat())) throw new Error("state: published file changed");
      const bytes = Buffer.alloc(entry.size);
      const { bytesRead } = await file.read({
        buffer: bytes,
        offset: 0,
        length: bytes.length,
        position: 0,
      });
      if (
        bytesRead !== entry.size ||
        !unchanged(entry, await file.stat()) ||
        !unchanged(entry, await lstat(path))
      ) {
        throw new Error("state: published file changed");
      }
      return createHash("sha256").update(bytes).digest("hex");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("state: ")) {
      throw new Error(`Wash private storage: ${error.message.slice(7)}`);
    }
    if (error instanceof Error && error.message.startsWith("Wash private storage: ")) throw error;
    throw new Error("Wash private storage: published file is unavailable");
  }
}
