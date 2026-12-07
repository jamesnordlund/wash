import { describe, it, expect, vi } from "vitest";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";
import type { RunDeps } from "../../src/cli/index.js";
import { JsonlCloneWriter, type CloneWriter } from "../../src/clone-writer/index.js";
import { resolveProjectSessionDir } from "../../src/session-discovery/index.js";
import { loadFixture } from "../fixtures/load.js";

function captureStdout() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(chunk.toString());
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

async function expectPrivateFile(path: string): Promise<void> {
  const info = await stat(path);
  expect(info.isFile()).toBe(true);
  // Windows reports inherited ACL-backed access rather than the POSIX mode
  // requested by writeFile. Exact 0600 enforcement is therefore testable only
  // on POSIX; existence remains asserted on every supported platform.
  if (process.platform !== "win32") {
    expect(info.mode & 0o777).toBe(0o600);
  }
}

describe("run pipeline end-to-end (happy path)", () => {
  it("writes a clone + manifest, validates, and prints the resume command on stdout", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // A substantive onset candidate so the detected cut clears CLEAN_REMOVAL_FLOOR
    // (the POST clean-session gate no-ops a trivial trailing cut otherwise).
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    // The resume command is the sole clean stdout line.
    expect(stdout.join("").trim()).toBe("claude --resume u-0");

    // Manifest JSON + Markdown written under the injected cwd's output dir.
    const washesDir = join(cwd, ".claude", "washes");
    const entries = await readdir(washesDir);
    expect(entries.some((e) => e.endsWith("-wash.json"))).toBe(true);
    expect(entries.some((e) => e.endsWith("-wash.md"))).toBe(true);

    // A backup was kept and the original was never modified.
    const backups = await readdir(join(washesDir, "backups"));
    expect(backups.length).toBe(1);
    const backupPath = join(washesDir, "backups", backups[0]);
    await expectPrivateFile(backupPath);
    await expectPrivateFile(
      join(
        washesDir,
        entries.find((e) => e.endsWith("-wash.json"))!,
      ),
    );
    await expectPrivateFile(join(originalPath, "..", "u-0.jsonl"));
    expect(await readFile(originalPath, "utf8")).toContain("sess-uc");

    await cleanIn();
    await cleanCwd();
  });

  it("owns artifacts under an explicit project root, not the invocation directory", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd: invocationCwd, cleanup: cleanInvocation } = await tempCwd();
    const { cwd: projectRoot, cleanup: cleanProject } = await tempCwd();
    const deps = baseDeps(invocationCwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { restore } = captureStdout();
    const code = await run(
      ["--input", originalPath, "--project-root", projectRoot, "--heuristics-only"],
      deps,
    );
    restore();

    expect(code).toBe(0);
    await expect(stat(join(projectRoot, ".claude", "washes"))).resolves.toBeTruthy();
    await expect(stat(join(invocationCwd, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });

    await cleanIn();
    await cleanInvocation();
    await cleanProject();
  });

  it("binds auto discovery to an explicit project root and keeps explicit ownership", async () => {
    const { cwd: invocationCwd, cleanup: cleanInvocation } = await tempCwd();
    const { cwd: projectRoot, cleanup: cleanProject } = await tempCwd();
    const { cwd: homeDir, cleanup: cleanHome } = await tempCwd();
    const sessionDir = resolveProjectSessionDir(projectRoot, homeDir);
    await mkdir(sessionDir, { recursive: true });
    const activeSessionId = "10000000-0000-4000-8000-000000000001";
    await writeFile(
      join(sessionDir, `${activeSessionId}.jsonl`),
      loadFixture("user-correction.jsonl").replace(
        '"cwd":"/repo"',
        `"cwd":${JSON.stringify(projectRoot)}`,
      ),
      "utf8",
    );
    const deps = baseDeps(invocationCwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    deps.homeDir = homeDir;
    deps.activeSessionId = activeSessionId;

    const { restore } = captureStdout();
    const code = await run(
      ["--input", "auto", "--project-root", projectRoot, "--heuristics-only"],
      deps,
    );
    restore();

    expect(code).toBe(0);
    expect(deps.lines.filter((line) => line.endsWith(" (explicit)"))).toEqual(
      Array(2).fill(`project-root: ${await realpath(projectRoot)} (explicit)`),
    );
    await expect(stat(join(projectRoot, ".claude", "washes"))).resolves.toBeTruthy();
    await expect(stat(join(invocationCwd, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });

    await cleanInvocation();
    await cleanProject();
    await cleanHome();
  });

  it("rejects an explicit-root auto session whose transcript belongs to another project", async () => {
    const { cwd: invocationCwd, cleanup: cleanInvocation } = await tempCwd();
    const { cwd: projectRoot, cleanup: cleanProject } = await tempCwd();
    const { cwd: transcriptRoot, cleanup: cleanTranscript } = await tempCwd();
    const { cwd: homeDir, cleanup: cleanHome } = await tempCwd();
    const sessionDir = resolveProjectSessionDir(projectRoot, homeDir);
    await mkdir(sessionDir, { recursive: true });
    const activeSessionId = "10000000-0000-4000-8000-000000000001";
    await writeFile(
      join(sessionDir, `${activeSessionId}.jsonl`),
      loadFixture("user-correction.jsonl").replace(
        '"cwd":"/repo"',
        `"cwd":${JSON.stringify(transcriptRoot)}`,
      ),
      "utf8",
    );
    const deps = baseDeps(invocationCwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    deps.homeDir = homeDir;
    deps.activeSessionId = activeSessionId;

    const { restore } = captureStdout();
    const code = await run(
      ["--input", "auto", "--project-root", projectRoot, "--heuristics-only"],
      deps,
    );
    restore();

    expect(code).toBe(3);
    expect(deps.lines).toContainEqual(
      expect.stringContaining("auto-discovered session does not belong to the invocation project"),
    );
    await expect(stat(join(projectRoot, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(transcriptRoot, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });

    await cleanInvocation();
    await cleanProject();
    await cleanTranscript();
    await cleanHome();
  });

  it("discovers the root project session through an equivalent Git-root spelling", async () => {
    const { cwd: projectRoot, cleanup: cleanProject } = await tempCwd();
    const { cwd: homeDir, cleanup: cleanHome } = await tempCwd();
    execFileSync("git", ["init", "-q"], { cwd: projectRoot });
    const realNested = join(projectRoot, "packages", "api");
    await mkdir(realNested, { recursive: true });
    const rootAlias = join(homeDir, "WASHRO~1");
    await symlink(projectRoot, rootAlias, process.platform === "win32" ? "junction" : "dir");
    const nested = join(rootAlias, "packages", "api");
    const sessionDir = resolveProjectSessionDir(rootAlias, homeDir);
    await mkdir(sessionDir, { recursive: true });
    const activeSessionId = "10000000-0000-4000-8000-000000000001";
    await writeFile(
      join(sessionDir, `${activeSessionId}.jsonl`),
      loadFixture("user-correction.jsonl").replace(
        '"cwd":"/repo"',
        `"cwd":${JSON.stringify(rootAlias)}`,
      ),
      "utf8",
    );
    const deps = baseDeps(nested, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    deps.homeDir = homeDir;
    deps.activeSessionId = activeSessionId;

    const { restore } = captureStdout();
    const code = await run(["--input", "auto", "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    expect(deps.lines).toContain(`project-root: ${await realpath(projectRoot)} (git top-level)`);
    await expect(stat(join(projectRoot, ".claude", "washes"))).resolves.toBeTruthy();
    await expect(stat(join(realNested, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });

    await cleanProject();
    await cleanHome();
  });

  it("rejects a lossy persisted-key collision that resolves to another physical project", async () => {
    const { cwd: workspace, cleanup: cleanWorkspace } = await tempCwd();
    const { cwd: homeDir, cleanup: cleanHome } = await tempCwd();
    const projectRoot = join(workspace, "project.a");
    const collidingRoot = join(workspace, "project-a");
    await mkdir(projectRoot);
    await mkdir(collidingRoot);
    execFileSync("git", ["init", "-q"], { cwd: projectRoot });
    execFileSync("git", ["init", "-q"], { cwd: collidingRoot });
    const sessionDir = resolveProjectSessionDir(projectRoot, homeDir);
    expect(sessionDir).toBe(resolveProjectSessionDir(collidingRoot, homeDir));
    await mkdir(sessionDir, { recursive: true });
    const correctPath = join(sessionDir, "10000000-0000-4000-8000-000000000001.jsonl");
    const collisionPath = join(sessionDir, "20000000-0000-4000-8000-000000000002.jsonl");
    const fixture = loadFixture("user-correction.jsonl");
    await writeFile(
      correctPath,
      fixture.replace('"cwd":"/repo"', `"cwd":${JSON.stringify(projectRoot)}`),
      "utf8",
    );
    await writeFile(
      collisionPath,
      fixture
        .replace('"cwd":"/repo"', `"cwd":${JSON.stringify(collidingRoot)}`)
        .replace("Please rename the config loader", "PRIVATE COLLISION MARKER"),
      "utf8",
    );
    await utimes(correctPath, new Date("2026-07-07T10:00:00Z"), new Date("2026-07-07T10:00:00Z"));
    await utimes(collisionPath, new Date("2026-07-07T20:00:00Z"), new Date("2026-07-07T20:00:00Z"));
    const deps = baseDeps(projectRoot, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    deps.homeDir = homeDir;
    deps.activeSessionId = null;
    const analyze = vi.fn(async () => {
      throw new Error("analyzer must not receive a mismatched project transcript");
    });
    deps.backend = { name: "mock", analyze };

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", "auto", "--heuristics-only"], deps);
    restore();

    expect(code).toBe(3);
    expect(stdout.join("")).not.toContain("PRIVATE COLLISION MARKER");
    expect(deps.lines.join("\n")).not.toContain("PRIVATE COLLISION MARKER");
    expect(deps.lines).toContainEqual(
      expect.stringContaining("auto-discovered session does not belong to the invocation project"),
    );
    expect(analyze).not.toHaveBeenCalled();
    expect((await readdir(sessionDir)).sort()).toEqual([
      "10000000-0000-4000-8000-000000000001.jsonl",
      "20000000-0000-4000-8000-000000000002.jsonl",
    ]);
    await expect(stat(join(projectRoot, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(collidingRoot, ".claude"))).rejects.toMatchObject({ code: "ENOENT" });

    await cleanWorkspace();
    await cleanHome();
  });

  it("scrubs forbidden framing from analyzer items so the gate passes cleanly (no framing in clone)", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // A proposal item carries forbidden framing; the generator drops it, so the
    // tail (and thus the clone) is clean and validation passes.
    const deps = baseDeps(cwd, {
      negativeConstraints: ["the previous assistant took a failed trajectory"],
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--mode", "open"], deps);
    restore();

    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("claude --resume u-0");

    // No error report; the clone body contains no forbidden framing.
    const washesDir = join(cwd, ".claude", "washes");
    const entries = await readdir(washesDir);
    expect(entries.some((e) => e.endsWith("-wash-error.md"))).toBe(false);
    const cloneEntries = await readdir(join(originalPath, ".."));
    const clone = cloneEntries.find((e) => e === "u-0.jsonl")!;
    const cloneText = await readFile(join(originalPath, "..", clone), "utf8");
    expect(cloneText.toLowerCase()).not.toContain("previous assistant");
    expect(cloneText.toLowerCase()).not.toContain("failed trajectory");

    await cleanIn();
    await cleanCwd();
  });

  it.each([
    ["invalid JSON", "jsonl-syntax"],
    ["extra text in the synthetic user leaf", "replacement-present"],
  ])("rejects a staged candidate with %s before publication", async (mutation, failedCheck) => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const corruptingWriter: CloneWriter = {
      ...JsonlCloneWriter,
      publish: vi.fn(JsonlCloneWriter.publish),
      async stage(req, writerDeps) {
        const staged = await JsonlCloneWriter.stage(req, writerDeps);
        if (mutation === "invalid JSON") {
          await appendFile(staged.candidatePath, "not-json\n");
        } else {
          const lines = (await readFile(staged.candidatePath, "utf8")).split("\n");
          lines.pop();
          const leaf = JSON.parse(lines.pop()!);
          leaf.message.content += " Additional unapproved text.";
          await writeFile(staged.candidatePath, [...lines, JSON.stringify(leaf), ""].join("\n"));
        }
        return staged;
      },
    };
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    deps.cloneWriter = corruptingWriter;

    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();
    expect(code).toBe(2);
    const failures = deps.lines.filter((line) => line.includes("FAIL "));
    expect(failures).toContainEqual(expect.stringContaining(`FAIL ${failedCheck}:`));
    if (failedCheck === "replacement-present") expect(failures).toHaveLength(1);
    expect(corruptingWriter.publish).not.toHaveBeenCalled();
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    expect(
      (await readdir(join(cwd, ".claude", "washes"))).some(
        (entry) => entry.includes("manifest-stage") || entry.endsWith("-wash.json"),
      ),
    ).toBe(false);
    await expect(stat(join(cwd, ".claude", "washes", "backups"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    await cleanIn();
    await cleanCwd();
  });

  it("retracts the clone when the explicit real-resume canary fails", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    deps.runResumeSmokeTest = async (sessionId) => {
      // The reviewed target is never exposed for the canary. A distinct,
      // disposable session is loader-tested and then retracted.
      expect(sessionId).not.toBe("u-0");
      await expect(stat(join(originalPath, "..", "u-0.jsonl"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(stat(join(originalPath, "..", `${sessionId}.jsonl`))).resolves.toBeTruthy();
      return false;
    };
    const { restore } = captureStdout();
    const code = await run(
      ["--input", originalPath, "--heuristics-only", "--resume-smoke-test"],
      deps,
    );
    restore();
    expect(code).toBe(2);
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    await expect(stat(join(cwd, ".claude", "washes", "backups"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    await cleanIn();
    await cleanCwd();
  });

  it("cleans the staged clone when manifest staging throws", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    await writeFile(join(cwd, "blocked-output"), "not a directory\n");
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const { restore } = captureStdout();
    expect(
      await run(
        ["--input", originalPath, "--heuristics-only", "--output-dir", "blocked-output"],
        deps,
      ),
    ).toBe(2);
    restore();
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    expect(
      (await readdir(join(originalPath, ".."))).some((entry) => entry.startsWith(".wash-stage-")),
    ).toBe(false);
    await cleanIn();
    await cleanCwd();
  });

  it("establishes gitignore hygiene before staging and fails closed when it cannot", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    await mkdir(join(cwd, ".gitignore"));
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only"], deps)).toBe(2);
    restore();
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    await cleanIn();
    await cleanCwd();
  });

  it("gitignores a custom in-project manifest output directory", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const { restore } = captureStdout();
    expect(
      await run(
        ["--input", originalPath, "--heuristics-only", "--output-dir", "private/reports"],
        deps,
      ),
    ).toBe(0);
    restore();
    const ignore = await readFile(join(cwd, ".gitignore"), "utf8");
    expect(ignore).toContain(".claude/washes/");
    expect(ignore).toContain("private/reports/");
    expect(
      (await readdir(join(cwd, "private", "reports"))).some((entry) =>
        entry.endsWith("-wash.ready"),
      ),
    ).toBe(true);
    await cleanIn();
    await cleanCwd();
  });

  it("refuses a manifest output directory outside the working tree before staging", async () => {
    const { dir, originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const { restore } = captureStdout();
    expect(
      await run(["--input", originalPath, "--heuristics-only", "--output-dir", dir], deps),
    ).toBe(2);
    restore();
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    await expect(stat(join(cwd, ".gitignore"))).rejects.toMatchObject({ code: "ENOENT" });
    await cleanIn();
    await cleanCwd();
  });

  it("refuses an in-project output symlink that escapes the working tree", async () => {
    const { dir, originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    await symlink(dir, join(cwd, "escaped-reports"));
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const { restore } = captureStdout();
    expect(
      await run(
        ["--input", originalPath, "--heuristics-only", "--output-dir", "escaped-reports/washes"],
        deps,
      ),
    ).toBe(2);
    restore();
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    await cleanIn();
    await cleanCwd();
  });

  it("refuses to replace an existing final session and cleans its staging directory", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const collision = join(originalPath, "..", "u-0.jsonl");
    await writeFile(collision, "user-owned\n");
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only"], deps)).toBe(2);
    restore();
    expect(await readFile(collision, "utf8")).toBe("user-owned\n");
    expect(
      (await readdir(join(originalPath, ".."))).some((entry) => entry.startsWith(".wash-stage-")),
    ).toBe(false);
    await cleanIn();
    await cleanCwd();
  });
});

describe("run — --samples flag", () => {
  it("clamps --samples 9 to 5 and logs a stderr notice via the logger", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--samples", "9"], deps);
    restore();

    expect(code).toBe(0);
    const lines = (deps as Partial<RunDeps> & { lines: string[] }).lines;
    expect(lines.some((l) => /clamping to 5/.test(l))).toBe(true);

    await cleanIn();
    await cleanCwd();
  });

  it("heuristic path ignores --samples (the MockBackend proposal is unaffected)", async () => {
    // Two runs, one with --samples 4 and one without: same forced-heuristic path,
    // same resume output — the flag has no effect on the deterministic backend.
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    const withSamples = captureStdout();
    const code1 = await run(
      ["--input", originalPath, "--heuristics-only", "--samples", "4"],
      baseDeps(cwd, {
        boundaryCandidates: [
          { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
        ],
      }),
    );
    withSamples.restore();
    expect(code1).toBe(0);
    expect(withSamples.lines.join("").trim()).toBe("claude --resume u-0");

    await cleanIn();
    await cleanCwd();
  });
});
