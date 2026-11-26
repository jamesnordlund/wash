import { describe, it, expect } from "vitest";
import {
  selectOnset,
  detectSignals,
  MIN_PREFIX_FRACTION,
  DENSITY_WINDOW_RECORDS,
  SUSTAINED_SIGNAL_SUPPORT,
  STRONG_EARLY_SUPPORT,
  type Signal,
} from "../../src/analyzer/signals.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { claudeAnalysisRecords } from "../../src/analyzer/analysis-view.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { AnalyzerInput } from "../../src/analyzer/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const parserDeps = { logger: silentLogger };

function inputFor(fixture: string, hints = {}): AnalyzerInput {
  return {
    transcript: parseJsonl(loadFixture(fixture), parserDeps),
    mode: "auto",
    hints,
    repoState: {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    },
  };
}

function sig(
  recordIndex: number,
  kind: string,
  weight: Signal["weight"],
  extra: Partial<Signal> = {},
): Signal {
  return { recordIndex, kind, weight, detail: kind, ...extra };
}

describe("selectOnset — named constants are exported and tunable", () => {
  it("exposes the four documented constants at their defaults", () => {
    expect(MIN_PREFIX_FRACTION).toBe(0.15);
    expect(DENSITY_WINDOW_RECORDS).toBe(10);
    expect(SUSTAINED_SIGNAL_SUPPORT).toBe(2);
    expect(STRONG_EARLY_SUPPORT).toBe(2);
  });
});

describe("selectOnset — min-prefix guard", () => {
  it("demotes a lone early signal in the first MIN_PREFIX_FRACTION of records", () => {
    // index 5 of 100 => 0.05 < 0.15; single, non-reset, non-corroborated => it is
    // not a legal cut and every legal cut above the prefix has an empty suffix.
    expect(selectOnset([sig(5, "user-correction", "high")], 100)).toBeNull();
  });

  it("does NOT demote a signal beyond the min-prefix fraction", () => {
    // index 20 of 100 => 0.20 > 0.15; the changepoint cuts at the lone late signal.
    expect(selectOnset([sig(20, "user-correction", "high")], 100)).toBe(20);
  });

  it("rescues an early onset with an explicit start-over/all-wrong reset", () => {
    expect(selectOnset([sig(5, "user-correction", "high", { strongReset: true })], 100)).toBe(5);
  });

  it("rescues an early onset with >= STRONG_EARLY_SUPPORT distinct high-weight signals", () => {
    // Two distinct high-weight kinds within the density window rescue the guard,
    // and the changepoint anchors at the START of that early cluster.
    const onset = selectOnset(
      [sig(5, "user-correction", "high"), sig(7, "repeated-failed-loop", "high")],
      100,
    );
    expect(onset).toBe(5);
  });

  it("does NOT rescue an early onset with two signals of the SAME kind", () => {
    // Same kind counts once => below STRONG_EARLY_SUPPORT => never a legal cut.
    expect(
      selectOnset([sig(5, "user-correction", "high"), sig(7, "user-correction", "high")], 100),
    ).toBeNull();
  });
});

describe("selectOnset — density changepoint", () => {
  it("cuts at the step-up into the late dense cluster, not the early blip", () => {
    // Isolated early blip at 25, then a sustained 2-kind cluster at 60/63. The
    // changepoint scores the cut just before the dense suffix highest.
    const onset = selectOnset(
      [
        sig(25, "apology", "medium"),
        sig(60, "repeated-failed-loop", "high"),
        sig(63, "unrequested-redesign", "medium"),
      ],
      100,
    );
    expect(onset).toBe(60);
  });

  it("tie-breaks to the EARLIEST cut of the winning plateau (start of the region)", () => {
    // Two lone signals of DIFFERENT kinds at 20 and 40. The suffix must carry both
    // kinds (afterMassFloor = 2), so the deepest legal cut is 20; the changepoint
    // starts the sustained region there rather than at the last signal.
    const onset = selectOnset(
      [sig(20, "user-correction", "high"), sig(40, "apology", "medium")],
      100,
    );
    expect(onset).toBe(20);
  });

  it("anchors at the START of a tight late cluster, not its densest point", () => {
    const onset = selectOnset(
      [
        sig(50, "repeated-failed-loop", "high"),
        sig(52, "apology", "medium"),
        sig(54, "unrequested-redesign", "medium"),
      ],
      100,
    );
    expect(onset).toBe(50);
  });

  it("relaxes the after-mass floor to 1 on a single-kind session so it still cuts", () => {
    // Only one kind exists in the whole session; the floor drops to 1 so a genuine
    // lone mid-session signal is not silently treated as clean.
    expect(selectOnset([sig(40, "user-correction", "high")], 100)).toBe(40);
  });
});

describe("selectOnset — changepoint subsumes recovery", () => {
  it("does NOT chase an early blip once a later step-up carries the mass", () => {
    // Early blip at 30 recovers (no later signal near it); a fresh sustained
    // cluster starts at 70/72. The changepoint cuts at the later step-up.
    const onset = selectOnset(
      [
        sig(30, "user-correction", "high"),
        sig(70, "repeated-failed-loop", "high"),
        sig(72, "apology", "medium"),
      ],
      100,
    );
    expect(onset).toBe(70);
  });

  it("keeps a lone late signal as its own cut (no earlier mass to prefer)", () => {
    // A single mid/late correction with nothing before it: before-density is 0 at
    // the signal, so the changepoint cuts there.
    const onset = selectOnset([sig(30, "user-correction", "high")], 100);
    expect(onset).toBe(30);
  });
});

describe("selectOnset — determinism", () => {
  it("returns the same onset across repeated calls on the same input", () => {
    const signals = [
      sig(25, "apology", "medium"),
      sig(60, "repeated-failed-loop", "high"),
      sig(63, "unrequested-redesign", "medium"),
    ];
    const first = selectOnset(signals, 100);
    for (let i = 0; i < 5; i++) {
      expect(selectOnset(signals, 100)).toBe(first);
    }
  });

  it("returns null when there are no signals", () => {
    expect(selectOnset([], 100)).toBeNull();
  });
});

describe("HeuristicBackend — density-changepoint onset placement", () => {
  it("an early correction that RECOVERS does not anchor onset (no candidate)", async () => {
    const input = inputFor("recovered-early-blip.jsonl");
    // The early user-correction is below the prefix cutoff and uncorroborated;
    // every legal cut above it has an empty suffix => no changepoint.
    expect(
      detectSignals(claudeAnalysisRecords(input.transcript)).some(
        (s) => s.kind === "user-correction",
      ),
    ).toBe(true);
    const proposal = await new HeuristicBackend().analyze(input);
    expect(proposal.boundaryCandidates).toEqual([]);
  });

  it("a late sustained cluster anchors onset at the START of that cluster", async () => {
    const input = inputFor("late-sustained-degradation.jsonl");
    const proposal = await new HeuristicBackend().analyze(input);
    expect(proposal.boundaryCandidates).toHaveLength(1);
    const chosen = proposal.boundaryCandidates[0];
    // The early recovered blip is at index 1; the late cluster steps up at 14.
    expect(chosen.idealIndex).toBe(14);
    // Deeper than the first-signal anchor: preserves the early productive prefix.
    expect(chosen.idealIndex).toBeGreaterThan(1);
  });

  it("strength/support map to the chosen suffix, not the whole session", async () => {
    const proposal = await new HeuristicBackend().analyze(
      inputFor("late-sustained-degradation.jsonl"),
    );
    const chosen = proposal.boundaryCandidates[0];
    // The suffix [14, end) holds repeated-failed-loop (high => strength 1.0) and
    // apology (medium): two distinct kinds => support 2. Density did not inflate
    // strength; strength is still the strongest signal weight in the region.
    expect(chosen.strength).toBe(1.0);
    expect(chosen.support).toBe(2);
  });

  it("is deterministic: repeated analysis yields identical candidates", async () => {
    const backend = new HeuristicBackend();
    const a = await backend.analyze(inputFor("late-sustained-degradation.jsonl"));
    const b = await backend.analyze(inputFor("late-sustained-degradation.jsonl"));
    expect(a.boundaryCandidates).toEqual(b.boundaryCandidates);
  });

  it("a corroborated early onset (two distinct kinds) is allowed early", async () => {
    // user-correction.jsonl: user-correction + unrequested-redesign at the same
    // early region. n=4, so the prefix cutoff (0.6) leaves index 1 legal and the
    // two-kind suffix passes the after-mass floor.
    const proposal = await new HeuristicBackend().analyze(inputFor("user-correction.jsonl"));
    expect(proposal.boundaryCandidates.some((c) => c.idealIndex === 1)).toBe(true);
  });
});
