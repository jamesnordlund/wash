import { describe, it, expect } from "vitest";
import { detectBoundary } from "../../src/boundary-detector/index.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { MockBackend } from "../../src/analyzer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { WashOptions } from "../../src/core/index.js";
import { WashAbort } from "../../src/core/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";
import { buildLogicalTurns } from "../../src/transcript-model/index.js";
import { rec, transcript as buildTranscript } from "../transcript-model/fixtures.js";

const parserDeps = { logger: silentLogger };
const detectDeps = { logger: silentLogger };
const repoState = {
  branch: null,
  git_status: null,
  changed_files: [],
  recent_commits: [],
  isRepo: false,
};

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

describe("detectBoundary — illegal ideal cut snaps to legal", () => {
  it("records snap_adjustment when the ideal preserve index splits a tool pair", async () => {
    const transcript = parseJsonl(
      loadFixture("ideal-illegal-boundary.jsonl"),
      parserDeps,
    );
    // Force the onset onto the tool_result (index 2): ideal preserve = 1, which
    // splits tool pair (1,2) and must snap back to 0.
    const proposal = await new MockBackend({
      boundaryCandidates: [
        { idealIndex: 2, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    }).analyze({ transcript, mode: "auto", hints: {}, repoState });

    const decision = detectBoundary(
      proposal,
      transcript,
      baseOptions(),
      detectDeps,
    );

    expect(decision.snap_adjustment).not.toBeNull();
    expect(decision.snap_adjustment?.from_index).toBe(1);
    expect(decision.snap_adjustment?.to_index).toBe(0);
    expect(decision.preserve_through.message_index).toBe(0);
  });
});

describe("detectBoundary — post-contamination compaction flagged", () => {
  it("sets compaction_flag when a compaction record postdates the onset", async () => {
    const transcript = parseJsonl(
      loadFixture("post-contamination-compaction.jsonl"),
      parserDeps,
    );
    expect(transcript.compactionIndices.length).toBeGreaterThanOrEqual(1);

    const proposal = await new HeuristicBackend().analyze({
      transcript,
      mode: "auto",
      hints: {},
      repoState,
    });
    const decision = detectBoundary(
      proposal,
      transcript,
      baseOptions(),
      detectDeps,
    );

    expect(decision.compaction_flag).not.toBeNull();
    // compaction record is at index 3, which postdates remove_from.
    expect(decision.compaction_flag?.record_index).toBe(3);
  });
});

describe("detectBoundary — S4: compaction retained in the preserved prefix", () => {
  it("flags a compaction whose index postdates onset but sits in the prefix", async () => {
    // Records: 0=user 1=asst 2=user 3=compaction(meta) 4=user 5=asst.
    // Onset at 4 (candidate ideal 4) -> preserve_through snaps to 2, remove_from=3.
    // The compaction at index 3 is now inside removeFrom here; to isolate the
    // preserved-prefix branch we push onset earlier and preserve further via a
    // later legal cut so the compaction lands strictly inside the prefix.
    const records = [
      rec({ type: "user" }), // 0
      rec({ type: "assistant" }), // 1
      rec({ type: "user" }), // 2 (contamination onset)
      rec({ type: "assistant" }), // 3
      rec({ type: "system", isCompaction: true }), // 4 compaction (meta, in prefix)
      rec({ type: "user" }), // 5
      rec({ type: "assistant" }), // 6
    ].map((r, i) => ({ ...r, index: i }));
    const t = buildTranscript(records, {
      compactionIndices: [4],
      logicalTurns: buildLogicalTurns(records),
    });

    // Onset candidate at index 2 (so contaminationOnset = 2). --turn 3 forces the
    // preserve boundary far past onset (through the last user turn), so the
    // compaction at index 4 is RETAINED in the preserved prefix rather than removed.
    const proposal = await new MockBackend({
      boundaryCandidates: [
        { idealIndex: 2, confidence: "high", summary: "onset", evidence: ["e"] },
      ],
    }).analyze({ transcript: t, mode: "auto", hints: {}, repoState });

    const decision = detectBoundary(
      proposal,
      t,
      baseOptions({ turn: 3 }),
      detectDeps,
    );

    // preserve_through snaps to the last legal message (6); remove_from = 7.
    // Compaction at 4 is in the PRESERVED prefix (4 < 7) and postdates onset (4 > 2),
    // so the new onset-based branch must still flag it.
    expect(decision.preserve_through.message_index).toBe(6);
    expect(decision.remove_from.message_index).toBe(7);
    expect(decision.compaction_flag).not.toBeNull();
    expect(decision.compaction_flag?.record_index).toBe(4);
  });
});

describe("detectBoundary — B2: no legal cut aborts cleanly", () => {
  it("throws WashAbort(no-clone-possible) when /wash is the first record", async () => {
    const transcript = parseJsonl(
      loadFixture("wash-at-index-0.jsonl"),
      parserDeps,
    );
    expect(transcript.washInvocationIndex).toBe(0);

    const proposal = await new MockBackend({ boundaryCandidates: [] }).analyze({
      transcript,
      mode: "auto",
      hints: {},
      repoState,
    });

    let thrown: unknown;
    try {
      detectBoundary(proposal, transcript, baseOptions(), detectDeps);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(WashAbort);
    expect((thrown as WashAbort).code).toBe("no-clone-possible");
  });
});
