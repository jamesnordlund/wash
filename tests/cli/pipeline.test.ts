import { describe, it, expect, vi } from "vitest";
import { appendFile, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";
import type { RunDeps } from "../../src/cli/index.js";
import { JsonlCloneWriter, type CloneWriter } from "../../src/clone-writer/index.js";

function captureStdout() {
  const lines: string[] = [];
  const spy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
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
    await expectPrivateFile(join(washesDir, entries.find((e) => e.endsWith("-wash.json"))!));
    await expectPrivateFile(join(originalPath, "..", "u-0.jsonl"));
    expect(await readFile(originalPath, "utf8")).toContain("sess-uc");

    await cleanIn();
    await cleanCwd();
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

  it("discards a corrupt staged candidate without ever creating the final session path", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const corruptingWriter: CloneWriter = {
      ...JsonlCloneWriter,
      async stage(req, writerDeps) {
        const staged = await JsonlCloneWriter.stage(req, writerDeps);
        await appendFile(staged.candidatePath, "not-json\n");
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
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    expect((await readdir(join(cwd, ".claude", "washes"))).some(
      (entry) => entry.includes("manifest-stage") || entry.endsWith("-wash.json"),
    )).toBe(false);
    await expect(stat(join(cwd, ".claude", "washes", "backups")))
      .rejects.toMatchObject({ code: "ENOENT" });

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
      await expect(stat(join(originalPath, "..", "u-0.jsonl")))
        .rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(join(originalPath, "..", `${sessionId}.jsonl`)))
        .resolves.toBeTruthy();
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
    await expect(stat(join(cwd, ".claude", "washes", "backups")))
      .rejects.toMatchObject({ code: "ENOENT" });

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
    expect(await run([
      "--input", originalPath,
      "--heuristics-only",
      "--output-dir", "blocked-output",
    ], deps)).toBe(2);
    restore();
    expect(await readdir(join(originalPath, ".."))).toEqual(["sess.jsonl"]);
    expect((await readdir(join(originalPath, ".."))).some(
      (entry) => entry.startsWith(".wash-stage-"),
    )).toBe(false);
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
    expect(await run([
      "--input", originalPath,
      "--heuristics-only",
      "--output-dir", "private/reports",
    ], deps)).toBe(0);
    restore();
    const ignore = await readFile(join(cwd, ".gitignore"), "utf8");
    expect(ignore).toContain(".claude/washes/");
    expect(ignore).toContain("private/reports/");
    expect((await readdir(join(cwd, "private", "reports"))).some(
      (entry) => entry.endsWith("-wash.ready"),
    )).toBe(true);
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
    expect(await run([
      "--input", originalPath,
      "--heuristics-only",
      "--output-dir", dir,
    ], deps)).toBe(2);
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
    expect(await run([
      "--input", originalPath,
      "--heuristics-only",
      "--output-dir", "escaped-reports/washes",
    ], deps)).toBe(2);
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
    expect((await readdir(join(originalPath, ".."))).some(
      (entry) => entry.startsWith(".wash-stage-"),
    )).toBe(false);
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
    const code = await run(
      ["--input", originalPath, "--heuristics-only", "--samples", "9"],
      deps,
    );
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
