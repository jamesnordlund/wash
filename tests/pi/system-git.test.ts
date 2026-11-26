import { afterEach, expect, it, vi } from "vitest";
import { assertOutsideGit } from "../../src/private-state/git.js";

const { execFile, lstat } = vi.hoisted(() => ({ execFile: vi.fn(), lstat: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));
vi.mock("node:fs/promises", () => ({ lstat }));

const path = "/synthetic/private-state";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it.skipIf(process.platform !== "darwin")(
  "uses a verified system Git with no workspace PATH or filters",
  async () => {
    vi.stubEnv("PATH", "/synthetic/workspace/bin");
    vi.stubEnv("DEVELOPER_DIR", "/synthetic/workspace/tools");
    vi.stubEnv("GIT_CONFIG_GLOBAL", "/synthetic/workspace/config");
    lstat.mockImplementation(async (file: string) => {
      if (file === "/usr/bin/git") return { isFile: () => true, uid: 0, mode: 0o755 };
      throw Object.assign(new Error("fixture absence"), { code: "ENOENT" });
    });
    execFile.mockImplementation((_file, _args, _opts, done) => {
      done(
        Object.assign(new Error("not a repository"), {
          code: 128,
          stdout: "",
          stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
        }),
      );
    });
    await expect(assertOutsideGit(path, true)).resolves.toBeUndefined();
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      "/usr/bin/git",
      ["--no-optional-locks", "rev-parse", "--is-inside-work-tree"],
      expect.objectContaining({
        cwd: path,
        env: {
          PATH: "/usr/bin:/bin",
          LC_ALL: "C",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
        },
      }),
      expect.any(Function),
    );
  },
);

it("fails closed without launching an unverified system Git", async () => {
  lstat.mockImplementation(async (file: string) => {
    if (file === "/usr/bin/git") return { isFile: () => true, uid: 501, mode: 0o775 };
    throw Object.assign(new Error("fixture absence"), { code: "ENOENT" });
  });
  await expect(assertOutsideGit(path, true)).rejects.toThrow(/worktree detection is unavailable/);
  expect(execFile).not.toHaveBeenCalled();
});
