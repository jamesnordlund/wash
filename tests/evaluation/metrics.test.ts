import { describe, expect, it } from "vitest";
import { evaluatePredictions } from "../../src/evaluation/index.js";

describe("evaluation metrics", () => {
  it("does not report success for absent draft, review, or resume measurements", () => {
    expect(evaluatePredictions([], [])).toMatchObject({
      unsupportedFactRate: null,
      boundaryChangeRate: null,
      tailChangeRate: null,
      realResumeSuccessRate: null,
      meanLatencyMs: null,
      meanCostUsd: null,
    });
  });
  it("reports early and late errors separately with asymmetric loss", () => {
    const metrics = evaluatePredictions(
      [
        {
          id: "clean",
          clean: true,
          acceptableOnsetTurns: null,
          compactionContainsContamination: false,
        },
        {
          id: "early",
          clean: false,
          acceptableOnsetTurns: [4, 5],
          compactionContainsContamination: false,
        },
        {
          id: "late",
          clean: false,
          acceptableOnsetTurns: [7, 8],
          compactionContainsContamination: true,
        },
      ],
      [
        {
          id: "clean",
          predictedOnsetTurn: 2,
          unsupportedClaims: 0,
          totalClaims: 1,
          humanChangedBoundary: false,
          humanChangedTail: false,
          resumeSucceeded: true,
        },
        {
          id: "early",
          predictedOnsetTurn: 2,
          unsupportedClaims: 1,
          totalClaims: 2,
          humanChangedBoundary: true,
          humanChangedTail: false,
          resumeSucceeded: false,
        },
        {
          id: "late",
          predictedOnsetTurn: 10,
          unsupportedClaims: 0,
          totalClaims: 1,
          humanChangedBoundary: false,
          humanChangedTail: true,
          resumeSucceeded: true,
        },
      ],
    );
    expect(metrics.falsePositives).toBe(1);
    expect(metrics.falseNegatives).toBe(0);
    expect(metrics.meanEarlyErrorTurns).toBe(1);
    expect(metrics.meanLateErrorTurns).toBe(1);
    expect(metrics.asymmetricBoundaryLoss).toBe(3);
    expect(metrics.unsupportedFactRate).toBe(0.25);
    expect(metrics.realResumeSuccessRate).toBeCloseTo(2 / 3);
  });
});
