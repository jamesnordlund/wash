import { describe, it, expect } from "vitest";
import { selectBackend, MockBackend } from "../../src/analyzer/index.js";
import type { AnalyzerBackend } from "../../src/analyzer/index.js";
import { silentLogger } from "../fixtures/load.js";

const modelStub: AnalyzerBackend = {
  name: "claude-cli",
  analyze() {
    throw new Error("model backend must not run in this test");
  },
};

describe("selectBackend — backend-selection rule", () => {
  it("picks heuristic when claude is not on PATH", () => {
    const backend = selectBackend({
      logger: silentLogger,
      pathHasClaude: () => false,
      forceHeuristics: false,
      makeModelBackend: () => modelStub,
    });
    expect(backend.name).toBe("heuristic");
  });

  it("picks heuristic when forceHeuristics even if claude is on PATH", () => {
    const backend = selectBackend({
      logger: silentLogger,
      pathHasClaude: () => true,
      forceHeuristics: true,
      makeModelBackend: () => modelStub,
    });
    expect(backend.name).toBe("heuristic");
  });

  it("selects the model backend when claude on PATH and not forced", () => {
    let factoryCalls = 0;
    const backend = selectBackend({
      logger: silentLogger,
      pathHasClaude: () => true,
      forceHeuristics: false,
      makeModelBackend: () => {
        factoryCalls++;
        return modelStub;
      },
    });
    expect(backend.name).toBe("claude-cli");
    expect(factoryCalls).toBe(1);
  });

  it("constructs (but does not spawn) the default model backend when no factory is injected", () => {
    // With claude on PATH and no injected factory, selection constructs a
    // ClaudeCliBackend. Construction spawns no process; the
    // real runner only fires on analyze(), which this test never calls.
    const backend = selectBackend({
      logger: silentLogger,
      pathHasClaude: () => true,
      forceHeuristics: false,
    });
    expect(backend.name).toBe("claude-cli");
  });

  it("MockBackend exposes the mock name and a fixed proposal", async () => {
    const backend = new MockBackend({ openQuestions: ["why?"] });
    expect(backend.name).toBe("mock");
    const proposal = await backend.analyze({
      transcript: {
        records: [],
        toolPairs: [],
        sidechainSpans: [],
        compactionIndices: [],
        washInvocationIndex: null,
        schemaFingerprint: { cli_version: null, observed_record_types: [] },
        logicalTurns: [],
      },
      mode: "auto",
      hints: {},
      repoState: {
        branch: null,
        git_status: null,
        changed_files: [],
        recent_commits: [],
        isRepo: false,
      },
    });
    expect(proposal.openQuestions).toEqual(["why?"]);
    expect(proposal.boundaryCandidates).toEqual([]);
  });
});
