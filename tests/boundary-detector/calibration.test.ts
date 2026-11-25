import { describe, it, expect } from "vitest";
import {
  calibrateConfidence,
  REMOVAL_FRACTION_FORCE_REVIEW,
  AGREEMENT_FORCE_REVIEW,
  type CalibrationInput,
} from "../../src/boundary-detector/calibration.js";
import type { BoundaryCandidate } from "../../src/analyzer/index.js";
import type { Hints } from "../../src/core/index.js";

function cand(overrides: Partial<BoundaryCandidate> = {}): BoundaryCandidate {
  return {
    idealIndex: 8,
    confidence: "high",
    summary: "onset",
    evidence: ["user-correction at record 8"],
    strength: 1.0,
    support: 1,
    ...overrides,
  };
}

function input(overrides: Partial<CalibrationInput> = {}): CalibrationInput {
  const chosen = overrides.chosen ?? cand();
  return {
    candidates: overrides.candidates ?? (chosen ? [chosen] : []),
    chosen,
    preserveThroughIndex: 7,
    totalRecords: 20,
    washInvocationIndex: null,
    hints: {} as Hints,
    hintRegionIndex: null,
    aggressiveExplicit: false,
    ...overrides,
  };
}

describe("calibrateConfidence — worked example (the real 162-record failure)", () => {
  it("large removal fraction forces review and caps confidence at medium", () => {
    // 162 records, lone user-correction at record 8, snap to preserve=7.
    // removedRecords = 162 - (7+1) = 154; removalFraction ≈ 0.95.
    const result = calibrateConfidence(
      input({
        totalRecords: 162,
        preserveThroughIndex: 7,
        chosen: cand({ idealIndex: 8, strength: 1.0, support: 1 }),
        candidates: [cand({ idealIndex: 8, strength: 1.0, support: 1 })],
      }),
    );
    expect(result.confidence).toBe("medium");
    expect(result.forceReview).toBe(true);
    expect(result.reasons[0]).toMatch(/removalImpact=0\.95 ≥ 0\.6.*forces review/);
    // corroboration=1 also independently withholds high.
    expect(result.reasons.some((r) => /corroboration=1/.test(r))).toBe(true);
  });
});

describe("calibrateConfidence — lone signal never reaches high", () => {
  it("a single well-separated high-strength candidate with corroboration=1 lands at medium", () => {
    // Small removal so the removalFraction gate is inactive; the ONLY thing
    // withholding high is the single-signal corroboration.
    const result = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 95, // removedRecords = 4, fraction 0.04
        chosen: cand({ strength: 1.0, support: 1 }),
        candidates: [cand({ strength: 1.0, support: 1 })],
      }),
    );
    expect(result.confidence).toBe("medium");
    expect(result.reasons.some((r) => /corroboration=1/.test(r))).toBe(true);
  });
});

describe("calibrateConfidence — one dominant, corroborated, well-separated, low removal → high", () => {
  it("reaches high when margin ≥ 0.30, corroboration ≥ 2, and removalFraction < 0.35", () => {
    const chosen = cand({ idealIndex: 90, strength: 1.0, support: 2 });
    const runnerUp = cand({
      idealIndex: 30,
      confidence: "low",
      strength: 0.3,
      support: 1,
    });
    const result = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 89, // removedRecords = 10, fraction 0.10
        chosen,
        candidates: [chosen, runnerUp],
      }),
    );
    expect(result.confidence).toBe("high");
    expect(result.forceReview).toBe(false);
  });
});

describe("calibrateConfidence — conversational impact governs record-count diagnostics", () => {
  it("does not cap confidence merely because many metadata records are removed", () => {
    const chosen = cand({ idealIndex: 50, strength: 1, support: 2 });
    const result = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 49,
        chosen,
        candidates: [chosen],
        removalImpact: {
          logicalTurnFraction: 0.02,
          userTurnFraction: 0.02,
          tokenFraction: 0.03,
        },
      }),
    );
    expect(result.removalFraction).toBe(0.5);
    expect(result.consequenceFraction).toBe(0.03);
    expect(result.confidence).toBe("high");
  });

  it("forces review when a small record slice removes most meaningful turns", () => {
    const chosen = cand({ idealIndex: 98, strength: 1, support: 2 });
    const result = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 97,
        chosen,
        candidates: [chosen],
        removalImpact: {
          logicalTurnFraction: 0.75,
          userTurnFraction: 1,
          tokenFraction: 0.1,
        },
      }),
    );
    expect(result.removalFraction).toBe(0.02);
    expect(result.consequenceFraction).toBe(1);
    expect(result.forceReview).toBe(true);
  });
});

describe("calibrateConfidence — hint agreement upgrades medium→high only when permitted", () => {
  const strong = () =>
    input({
      totalRecords: 100,
      preserveThroughIndex: 89,
      chosen: cand({ idealIndex: 90, strength: 0.6, support: 2 }),
      candidates: [
        cand({ idealIndex: 90, strength: 0.6, support: 2 }),
        cand({ idealIndex: 20, confidence: "low", strength: 0.2, support: 1 }),
      ],
    });

  it("raises a medium base to high when hint agrees and margin/corroboration/removal permit", () => {
    const result = calibrateConfidence({
      ...strong(),
      hintRegionIndex: 90, // |89 - 90| = 1 ≤ HINT_AGREEMENT_RECORDS
    });
    expect(result.confidence).toBe("high");
    expect(result.reasons.some((r) => /hint agreement/.test(r))).toBe(true);
  });

  it("does NOT upgrade when hint agrees but the removal fraction is too large", () => {
    const result = calibrateConfidence({
      ...strong(),
      preserveThroughIndex: 30, // removedRecords = 69, fraction 0.69 ≥ force-review
      hintRegionIndex: 30,
    });
    expect(result.confidence).toBe("medium");
    expect(result.forceReview).toBe(true);
  });

  it("does NOT upgrade when there is no hint agreement", () => {
    const result = calibrateConfidence({ ...strong(), hintRegionIndex: null });
    expect(result.confidence).toBe("medium");
  });
});

describe("calibrateConfidence — --aggressive lifts the removal cap and records the override", () => {
  it("does not force review on removal grounds and records the override reason", () => {
    const result = calibrateConfidence(
      input({
        totalRecords: 162,
        preserveThroughIndex: 7, // fraction ≈ 0.95
        aggressiveExplicit: true,
        chosen: cand({ strength: 1.0, support: 1 }),
        candidates: [cand({ strength: 1.0, support: 1 })],
      }),
    );
    expect(result.forceReview).toBe(false);
    expect(result.reasons.some((r) => /--aggressive.*override honored/.test(r))).toBe(true);
  });
});

describe("calibrateConfidence — graceful degradation (strength/support absent)", () => {
  it("never inflates to high when strength and support are omitted", () => {
    const chosen: BoundaryCandidate = {
      idealIndex: 90,
      confidence: "high",
      summary: "onset",
      evidence: ["e"],
      // strength and support intentionally omitted
    };
    const result = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 89, // small removal fraction
        chosen,
        candidates: [chosen],
      }),
    );
    // strength maps to 0.9 (base high) but support defaults to 1 (< CORROBORATION_HIGH),
    // so high is unreachable and the layer lands at medium.
    expect(result.confidence).toBe("medium");
    expect(result.forceReview).toBe(false);
  });
});

describe("calibrateConfidence — lone medium signal, small cut", () => {
  it("stays medium and records the corroboration reason", () => {
    const chosen = cand({ strength: 0.6, support: 1, confidence: "medium" });
    const result = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 95, // small removal fraction
        chosen,
        candidates: [chosen],
      }),
    );
    expect(result.confidence).toBe("medium");
    expect(result.forceReview).toBe(false);
    expect(result.reasons.some((r) => /corroboration=1/.test(r))).toBe(true);
  });
});

describe("calibrateConfidence — model agreement guard (step 2a, additive)", () => {
  it("agreement < AGREEMENT_FORCE_REVIEW forces review and caps at medium", () => {
    const chosen = cand({ strength: 1 / 3, support: 1, confidence: "low" });
    const result = calibrateConfidence(
      input({
        totalRecords: 162,
        preserveThroughIndex: 154, // small removal fraction so only agreement fires
        chosen,
        candidates: [chosen],
        agreement: 1 / 3,
      }),
    );
    expect(result.forceReview).toBe(true);
    expect(result.confidence).not.toBe("high");
    expect(result.reasons.some((r) => /samples disagree, review forced/.test(r))).toBe(true);
  });

  it("agreement exactly at the threshold does NOT force review on this term (strict <)", () => {
    const chosen = cand({ strength: 0.5, support: 1, confidence: "medium" });
    const result = calibrateConfidence(
      input({
        totalRecords: 162,
        preserveThroughIndex: 154,
        chosen,
        candidates: [chosen],
        agreement: AGREEMENT_FORCE_REVIEW,
      }),
    );
    expect(result.reasons.some((r) => /samples disagree/.test(r))).toBe(false);
  });

  it("agreement undefined leaves the ladder inert (heuristic path unchanged)", () => {
    const chosen = cand({ idealIndex: 90, strength: 1.0, support: 2 });
    const runnerUp = cand({ idealIndex: 30, confidence: "low", strength: 0.3, support: 1 });
    const withAgreement = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 89,
        chosen,
        candidates: [chosen, runnerUp],
        agreement: undefined,
      }),
    );
    const withoutField = calibrateConfidence(
      input({
        totalRecords: 100,
        preserveThroughIndex: 89,
        chosen,
        candidates: [chosen, runnerUp],
      }),
    );
    // Same inputs, agreement absent both ways -> identical result (byte-for-byte).
    expect(withAgreement).toEqual(withoutField);
    expect(withAgreement.confidence).toBe("high");
    expect(withAgreement.forceReview).toBe(false);
  });
});

describe("calibrateConfidence — low / no-candidate forces review", () => {
  it("no chosen candidate yields low and forces review", () => {
    const result = calibrateConfidence(input({ chosen: null, candidates: [] }));
    expect(result.confidence).toBe("low");
    expect(result.forceReview).toBe(true);
    expect(result.reasons.some((r) => /no strong signal/.test(r))).toBe(true);
  });
});

describe("calibrateConfidence — force-review threshold boundary", () => {
  it("fires exactly at REMOVAL_FRACTION_FORCE_REVIEW", () => {
    // total 10, force at fraction 0.6 => removedRecords 6 => preserve = 3.
    const total = 10;
    const preserve = total - Math.round(total * REMOVAL_FRACTION_FORCE_REVIEW) - 1;
    const result = calibrateConfidence(
      input({
        totalRecords: total,
        preserveThroughIndex: preserve,
        chosen: cand({ strength: 1.0, support: 3 }),
        candidates: [cand({ strength: 1.0, support: 3 })],
      }),
    );
    expect(result.forceReview).toBe(true);
    expect(result.confidence).toBe("medium");
  });
});
