export interface EvaluationLabel {
  id: string;
  clean: boolean;
  acceptableOnsetTurns: [number, number] | null;
  compactionContainsContamination: boolean;
}

export interface EvaluationPrediction {
  id: string;
  predictedOnsetTurn: number | null;
  unsupportedClaims: number;
  totalClaims: number;
  humanChangedBoundary: boolean | null;
  humanChangedTail: boolean | null;
  resumeSucceeded: boolean | null;
  latencyMs?: number;
  costUsd?: number;
}

export interface EvaluationMetrics {
  labeledSessions: number;
  cleanSessions: number;
  contaminatedSessions: number;
  falsePositives: number;
  falseNegatives: number;
  acceptableBoundaries: number;
  meanEarlyErrorTurns: number;
  meanLateErrorTurns: number;
  asymmetricBoundaryLoss: number;
  unsupportedFactRate: number | null;
  boundaryChangeRate: number | null;
  tailChangeRate: number | null;
  realResumeSuccessRate: number | null;
  meanLatencyMs: number | null;
  meanCostUsd: number | null;
}

function mean(values: number[]): number {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

/** Reduce held-out labels without collapsing destructive early and late errors. */
export function evaluatePredictions(
  labels: EvaluationLabel[],
  predictions: EvaluationPrediction[],
  weights: { early: number; late: number } = { early: 2, late: 1 },
): EvaluationMetrics {
  const byId = new Map(predictions.map((prediction) => [prediction.id, prediction]));
  const early: number[] = [];
  const late: number[] = [];
  let falsePositives = 0;
  let falseNegatives = 0;
  let acceptableBoundaries = 0;
  let unsupportedClaims = 0;
  let totalClaims = 0;
  const boundaryReviews: boolean[] = [];
  const tailReviews: boolean[] = [];
  const resumes: boolean[] = [];
  const latencies: number[] = [];
  const costs: number[] = [];

  for (const label of labels) {
    const prediction = byId.get(label.id);
    if (!prediction) throw new Error(`missing prediction for ${label.id}`);
    if (label.clean && prediction.predictedOnsetTurn !== null) falsePositives++;
    if (!label.clean && prediction.predictedOnsetTurn === null) falseNegatives++;
    if (!label.clean && prediction.predictedOnsetTurn !== null && label.acceptableOnsetTurns) {
      const [min, max] = label.acceptableOnsetTurns;
      const earlyError = Math.max(0, min - prediction.predictedOnsetTurn);
      const lateError = Math.max(0, prediction.predictedOnsetTurn - max);
      early.push(earlyError);
      late.push(lateError);
      if (earlyError === 0 && lateError === 0) acceptableBoundaries++;
    }
    unsupportedClaims += prediction.unsupportedClaims;
    totalClaims += prediction.totalClaims;
    if (prediction.humanChangedBoundary !== null)
      boundaryReviews.push(prediction.humanChangedBoundary);
    if (prediction.humanChangedTail !== null) tailReviews.push(prediction.humanChangedTail);
    if (prediction.resumeSucceeded !== null) resumes.push(prediction.resumeSucceeded);
    if (prediction.latencyMs !== undefined) latencies.push(prediction.latencyMs);
    if (prediction.costUsd !== undefined) costs.push(prediction.costUsd);
  }

  const meanEarlyErrorTurns = mean(early);
  const meanLateErrorTurns = mean(late);
  return {
    labeledSessions: labels.length,
    cleanSessions: labels.filter((label) => label.clean).length,
    contaminatedSessions: labels.filter((label) => !label.clean).length,
    falsePositives,
    falseNegatives,
    acceptableBoundaries,
    meanEarlyErrorTurns,
    meanLateErrorTurns,
    asymmetricBoundaryLoss: weights.early * meanEarlyErrorTurns + weights.late * meanLateErrorTurns,
    unsupportedFactRate: totalClaims > 0 ? unsupportedClaims / totalClaims : null,
    boundaryChangeRate: boundaryReviews.length
      ? boundaryReviews.filter(Boolean).length / boundaryReviews.length
      : null,
    tailChangeRate: tailReviews.length
      ? tailReviews.filter(Boolean).length / tailReviews.length
      : null,
    realResumeSuccessRate:
      resumes.length > 0 ? resumes.filter(Boolean).length / resumes.length : null,
    meanLatencyMs: latencies.length > 0 ? mean(latencies) : null,
    meanCostUsd: costs.length > 0 ? mean(costs) : null,
  };
}
