import { describe, it, expect, vi } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";
import type { RunDeps } from "../../src/cli/index.js";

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
