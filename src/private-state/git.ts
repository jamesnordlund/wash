import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

/** Internal read-only probe. Ambiguous discovery (including a broken .git marker) is unsafe. */
export async function assertOutsideGit(path: string, trustedSystemGit = false): Promise<void> {
  for (let dir = path; ; dir = dirname(dir)) {
    try {
      await lstat(join(dir, ".git"));
      throw new Error("Wash private storage: destination is in a Git worktree or repository");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (dirname(dir) === dir) break;
  }
  try {
    const git = trustedSystemGit ? "/usr/bin/git" : "git";
    if (trustedSystemGit) {
      const info = await lstat(git);
      if (
        process.platform !== "darwin" ||
        !info.isFile() ||
        info.uid !== 0 ||
        info.mode & 0o022 ||
        !(info.mode & 0o111)
      )
        throw new Error("Untrusted system Git");
    }
    await promisify(execFile)(git, ["--no-optional-locks", "rev-parse", "--is-inside-work-tree"], {
      timeout: 3000,
      maxBuffer: 256 * 1024,
      cwd: path,
      env: {
        PATH: trustedSystemGit ? "/usr/bin:/bin" : process.env.PATH,
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
      },
    });
  } catch (error) {
    const { code, stdout, stderr } = error as { code?: unknown; stdout?: string; stderr?: string };
    if (
      code === 128 &&
      stdout === "" &&
      stderr === "fatal: not a git repository (or any of the parent directories): .git\n"
    )
      return;
    throw new Error("Wash private storage: Git worktree detection is unavailable");
  }
  // A successful `false` also points at Git metadata or a bare repository.
  throw new Error("Wash private storage: destination is in a Git worktree or repository");
}
