import { describe, it, expect, vi } from "vitest";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps, proposal } from "./helpers.js";
import type {
  AnalyzerBackend,
  AnalyzerInput,
  AnalyzerProposal,
} from "../../src/analyzer/index.js";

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

/** A backend that records how many times its ensemble `analyze` is invoked. */
function spyBackend(fixed: Partial<AnalyzerProposal> = {}): AnalyzerBackend & {
  calls: number;
} {
  const p = proposal(fixed);
  return {
    name: "mock" as const,
    calls: 0,
    analyze(_input: AnalyzerInput): Promise<AnalyzerProposal> {
      this.calls++;
      return Promise.resolve(p);
    },
  };
}

async function noArtifacts(cwd: string, dir: string): Promise<void> {
  expect(existsSync(join(cwd, ".claude"))).toBe(false);
  expect(await readdir(join(dir, "project"))).toEqual(["sess.jsonl"]);
}

describe("clean-session PRE-gate", () => {
  it("no heuristic signal => no-op, model ensemble NOT invoked, nothing written, exit 0", async () => {
    const { dir, originalPath, cleanup: cleanIn } =
      await stageInput("resolved-with-evidence.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    const backend = spyBackend({
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const deps = baseDeps(cwd);
    deps.backend = backend;

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    // The efficiency win: the ensemble backend was never called.
    expect(backend.calls).toBe(0);
    // Nothing on stdout; the reason is on stderr (the recording logger).
    expect(stdout.join("")).toBe("");
    expect(deps.lines.some((l) => /no contamination signal detected/.test(l))).toBe(
      true,
    );
    await noArtifacts(cwd, dir);

    await cleanIn();
    await cleanCwd();
  });

  it("a signal-bearing fixture proceeds to full analysis (gate does not fire)", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    const backend = spyBackend({
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });
    const deps = baseDeps(cwd);
    deps.backend = backend;

    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    // The heuristic signal survived the floor, so the ensemble backend ran.
    expect(backend.calls).toBe(1);
    expect(
      deps.lines.some((l) => /no contamination signal detected/.test(l)),
    ).toBe(false);

    await cleanIn();
    await cleanCwd();
  });

  it("repeated runs on a clean fixture yield an identical no-op verdict (determinism)", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("resolved-with-evidence.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    const run1Deps = baseDeps(cwd);
    const run2Deps = baseDeps(cwd);
    const cap1 = captureStdout();
    const code1 = await run(["--input", originalPath, "--heuristics-only"], run1Deps);
    cap1.restore();
    const cap2 = captureStdout();
    const code2 = await run(["--input", originalPath, "--heuristics-only"], run2Deps);
    cap2.restore();

    expect(code1).toBe(0);
    expect(code2).toBe(0);
    expect(cap1.lines.join("")).toBe("");
    expect(cap2.lines.join("")).toBe("");

    await cleanIn();
    await cleanCwd();
  });
});

describe("clean-session POST-gate", () => {
  it("conversational impact < 5% => no-op, no tail/clone/manifest, exit 0", async () => {
    const { dir, originalPath, cleanup: cleanIn } =
      await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    // 52 records / 26 logical user turns; onset at 51 removes one turn (<5%).
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 51, confidence: "high", summary: "late onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    expect(stdout.join("")).toBe("");
    expect(
      deps.lines.some((l) => /doesn't appear contaminated/.test(l)),
    ).toBe(true);
    expect(deps.lines.some((l) => /conversational impact/.test(l))).toBe(true);
    await noArtifacts(cwd, dir);

    await cleanIn();
    await cleanCwd();
  });

  it("removalFraction >= 5% proceeds to a normal wash (clone written)", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    // Consensus onset at 10 removes most logical turns — a substantive cut.
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 10, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("claude --resume u-0");
    const entries = await readdir(join(cwd, ".claude", "washes"));
    expect(entries.some((e) => e.endsWith("-wash.json"))).toBe(true);

    await cleanIn();
    await cleanCwd();
  });

  it("appends the minority-dissent note when samples disagreed on an earlier onset", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    // agreement present => the consensus candidate is [0]; later candidates become
    // `disagreement-onset-*` alternatives. Consensus at 51 (trivial) fires the gate;
    // the dissenting onset at 2 is noted.
    const deps = baseDeps(cwd, {
      agreement: 0.66,
      sampleCount: 3,
      boundaryCandidates: [
        { idealIndex: 51, confidence: "high", summary: "consensus", evidence: ["e"], support: 2 },
        { idealIndex: 2, confidence: "medium", summary: "dissent", evidence: ["d"], support: 1 },
      ],
    });

    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only"], deps);
    restore();

    expect(code).toBe(0);
    expect(
      deps.lines.some((l) => /doesn't appear contaminated/.test(l)),
    ).toBe(true);
    expect(deps.lines.some((l) => /1 sample\(s\) disagreed/.test(l))).toBe(true);

    await cleanIn();
    await cleanCwd();
  });
});

describe("clean-session overrides bypass BOTH gates", () => {
  it("--force washes a no-signal (PRE-gate) fixture", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("resolved-with-evidence.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--force"], deps);
    restore();

    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("claude --resume u-0");

    await cleanIn();
    await cleanCwd();
  });

  it("--turn N washes a trivial-removal (POST-gate) fixture", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // --turn is an explicit boundary; the POST-gate is skipped. The MockBackend
    // onset is trivial (near the end), yet --turn names an earlier cut so the wash
    // proceeds — proving the override bypasses the gate.
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 51, confidence: "high", summary: "late onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(
      ["--input", originalPath, "--heuristics-only", "--turn", "3"],
      deps,
    );
    restore();

    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("claude --resume u-0");

    await cleanIn();
    await cleanCwd();
  });

  it("a free-form hint does not assert contamination or bypass the PRE-gate", async () => {
    const { originalPath, cleanup: cleanIn } =
      await stageInput("resolved-with-evidence.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(
      ["--input", originalPath, "--heuristics-only", "--hint", "the parser fix"],
      deps,
    );
    restore();

    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("");
    expect(deps.lines.some((line) => /no contamination signal/.test(line))).toBe(true);

    await cleanIn();
    await cleanCwd();
  });

  it("a matching free-form hint remains context-only on a no-signal session", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("unresolved.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd);
    const { lines: stdout, restore } = captureStdout();
    const code = await run([
      "--input", originalPath,
      "--heuristics-only",
      "--hint", "race condition flaky",
    ], deps);
    restore();
    expect(code).toBe(0);
    expect(stdout.join("")).toBe("");
    expect(deps.lines.some((line) => /no contamination signal/.test(line))).toBe(true);
    await cleanIn();
    await cleanCwd();
  });
});

describe("clean-session under --dry-run prints the same determination", () => {
  it("PRE-gate under --dry-run: prints nothing-to-wash, writes nothing, exit 0", async () => {
    const { dir, originalPath, cleanup: cleanIn } =
      await stageInput("resolved-with-evidence.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd);

    const { lines: stdout, restore } = captureStdout();
    const code = await run(
      ["--input", originalPath, "--heuristics-only", "--dry-run"],
      deps,
    );
    restore();

    expect(code).toBe(0);
    expect(stdout.join("")).toBe("");
    expect(
      deps.lines.some((l) => /no contamination signal detected/.test(l)),
    ).toBe(true);
    await noArtifacts(cwd, dir);

    await cleanIn();
    await cleanCwd();
  });

  it("POST-gate under --dry-run: prints the trivial-removal determination, writes nothing", async () => {
    const { dir, originalPath, cleanup: cleanIn } =
      await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        { idealIndex: 51, confidence: "high", summary: "late onset", evidence: ["e"] },
      ],
    });

    const { restore } = captureStdout();
    const code = await run(
      ["--input", originalPath, "--heuristics-only", "--dry-run"],
      deps,
    );
    restore();

    expect(code).toBe(0);
    expect(
      deps.lines.some((l) => /doesn't appear contaminated/.test(l)),
    ).toBe(true);
    await noArtifacts(cwd, dir);

    await cleanIn();
    await cleanCwd();
  });
});
