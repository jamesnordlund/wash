import { describe, it, expect } from "vitest";
import { detectBoundary } from "../../src/boundary-detector/index.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { WashOptions } from "../../src/core/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const parserDeps = { logger: silentLogger };
const detectDeps = { logger: silentLogger };

function baseOptions(overrides: Partial<WashOptions> = {}): WashOptions {
  return {
    mode: "auto",
    turn: null,
    strategy: "default",
    hints: {},
    input: "auto",
    outputDir: ".claude/washes",
    dryRun: false,
    review: false,
    forceHeuristics: true,
    tokenCap: 800,
    resumeSmokeTest: false,
    deferredFlags: [],
    samples: 3,
    samplesRequested: 3,
    force: false,
    ...overrides,
  };
}

describe("detectBoundary — a semantic hint shifts the boundary", () => {
  it("produces a different boundary index with a hint vs. without", async () => {
    // `unresolved` has no hard signal, so without a hint the detector falls back
    // to preserving the most. A semantic hint introduces an earlier onset,
    // measurably shifting the selected boundary.
    const transcript = parseJsonl(loadFixture("unresolved.jsonl"), parserDeps);
    const repoState = {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    };

    const noHintProposal = await new HeuristicBackend().analyze({
      transcript,
      mode: "auto",
      hints: {},
      repoState,
    });
    const hintProposal = await new HeuristicBackend().analyze({
      transcript,
      mode: "auto",
      hints: { avoid: "race condition flaky" },
      repoState,
    });

    const noHint = detectBoundary(
      noHintProposal,
      transcript,
      baseOptions(),
      detectDeps,
    );
    const withHint = detectBoundary(
      hintProposal,
      transcript,
      baseOptions({ hints: { avoid: "race condition flaky" } }),
      detectDeps,
    );

    expect(withHint.preserve_through.message_index).not.toBe(
      noHint.preserve_through.message_index,
    );
    expect(withHint.strategy).toBe("hinted");
  });
});
