import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { resolveProjectRoot } from "../../src/project-root/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { resolveProjectSessionDir } from "../../src/session-discovery/index.js";
import { recordingLogger } from "../cli/helpers.js";

describe("project-root resolution", () => {
  const cleanups: string[] = [];

  afterEach(async () => {
    for (const directory of cleanups.splice(0)) {
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function temp(prefix: string): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), prefix));
    cleanups.push(directory);
    return directory;
  }

  it("uses an explicit canonical project root", async () => {
    const cwd = await temp("wash-root-explicit-");
    const child = join(cwd, "child");
    await mkdir(child);
    const { logger } = recordingLogger();
    const result = await resolveProjectRoot({
      explicitRoot: "..",
      invocationCwd: child,
      sourcePath: null,
      transcript: null,
      homeDir: cwd,
      logger,
    });
    expect(result.root).toBe(await realpath(cwd));
    expect(result.source).toBe("explicit");
  });

  it("collapses a subdirectory invocation to the Git top-level", async () => {
    const root = await temp("wash-root-git-");
    execFileSync("git", ["init", "-q"], { cwd: root });
    const nested = join(root, "packages", "api");
    await mkdir(nested, { recursive: true });
    const { logger } = recordingLogger();
    const result = await resolveProjectRoot({
      explicitRoot: null,
      invocationCwd: nested,
      sourcePath: null,
      transcript: null,
      homeDir: root,
      logger,
    });
    const rawGitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: nested,
      encoding: "utf8",
    }).trim();
    expect(result.root).toBe(await realpath(root));
    expect(result.source).toBe("git");
    expect(result.sessionRoots).toContain(result.root);
    expect(result.sessionRoots).toContain(rawGitRoot);
    expect(await Promise.all(result.sessionRoots.map((path) => realpath(path)))).toEqual(
      result.sessionRoots.map(() => result.root),
    );
    expect(result.sessionRoots).not.toContain(nested);
  });

  it("retains a filesystem-proven 8.3-style Git-root alias from the invocation", async () => {
    const root = await temp("wash-root-long-project-");
    const aliases = await temp("wash-root-aliases-");
    execFileSync("git", ["init", "-q"], { cwd: root });
    const nested = join(root, "packages", "api");
    await mkdir(nested, { recursive: true });
    const alias = join(aliases, "WASHRO~1");
    await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
    const { logger } = recordingLogger();

    const result = await resolveProjectRoot({
      explicitRoot: null,
      invocationCwd: join(alias, "packages", "api"),
      sourcePath: null,
      transcript: null,
      homeDir: aliases,
      logger,
    });

    expect(result.root).toBe(await realpath(root));
    expect(result.source).toBe("git");
    expect(result.sessionRoots).toContain(alias);
    expect(await Promise.all(result.sessionRoots.map((path) => realpath(path)))).toEqual(
      result.sessionRoots.map(() => result.root),
    );
  });

  it("uses canonical invocation cwd for a non-Git project", async () => {
    const cwd = await temp("wash-root-fallback-");
    await writeFile(join(cwd, "file.txt"), "x");
    const { logger } = recordingLogger();
    const result = await resolveProjectRoot({
      explicitRoot: null,
      invocationCwd: cwd,
      sourcePath: null,
      transcript: null,
      homeDir: cwd,
      logger,
    });
    expect(result.root).toBe(await realpath(cwd));
    expect(result.source).toBe("invocation");
  });

  it("trusts a transcript cwd only when it owns the selected session directory", async () => {
    const homeDir = await temp("wash-root-home-");
    const cwd = await temp("wash-root-transcript-");
    const sessionDir = resolveProjectSessionDir(cwd, homeDir);
    await mkdir(sessionDir, { recursive: true });
    const sourcePath = join(sessionDir, "session.jsonl");
    const raw = `${JSON.stringify({
      type: "user",
      uuid: "user-1",
      parentUuid: null,
      sessionId: "session",
      version: "2.1.220",
      cwd,
      userType: "external",
      isSidechain: false,
      message: { role: "user", content: "request" },
    })}\n`;
    await writeFile(sourcePath, raw);
    const { logger } = recordingLogger();
    const transcript = parseJsonl(raw, { logger });
    const result = await resolveProjectRoot({
      explicitRoot: null,
      invocationCwd: homeDir,
      sourcePath,
      transcript,
      homeDir,
      logger,
    });

    expect(result.root).toBe(await realpath(cwd));
    expect(result.source).toBe("transcript");
    expect(result.transcriptCwd).toBe(await realpath(cwd));
  });

  it("rejects an unavailable explicit root", async () => {
    const cwd = await temp("wash-root-missing-");
    const { logger } = recordingLogger();
    await expect(
      resolveProjectRoot({
        explicitRoot: "missing",
        invocationCwd: cwd,
        sourcePath: null,
        transcript: null,
        homeDir: cwd,
        logger,
      }),
    ).rejects.toThrow("--project-root is not an existing directory");
  });
});
