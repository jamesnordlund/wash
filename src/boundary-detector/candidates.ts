import type { AnalysisView } from "../analyzer/index.js";

/** All legal preserve boundaries in ascending order, excluding invocation activity. */
export function legalCutPoints(view: AnalysisView): number[] {
  const end = Math.min(view.washInvocationIndex ?? view.records.length, view.records.length);
  return view.legalCuts
    .map(({ index }) => index)
    .filter((index) => Number.isInteger(index) && index >= 0 && index < end)
    .sort((a, b) => a - b);
}

/**
 * Snap an ideal preserve index to the nearest legal cut at or before it. The
 * preserve boundary keeps records 0..k inclusive; contamination onset lives at
 * `onset`, so we preserve no more than `onset - 1` (never retain contamination).
 */
export function snapPreserve(
  points: readonly number[],
  idealPreserve: number,
): { index: number; from: number } {
  return {
    index: points.filter((point) => point <= idealPreserve).at(-1) ?? -1,
    from: idealPreserve,
  };
}

/**
 * Latest legal cut at or after `defaultIndex` (conservative — larger prefix),
 * still legal and before /wash.
 */
export function laterLegal(points: number[], defaultIndex: number): number | null {
  const after = points.filter((p) => p > defaultIndex);
  return after[0] ?? null;
}

/** Earliest legal cut at or before `defaultIndex` (aggressive — smaller prefix). */
export function earlierLegal(points: number[], defaultIndex: number): number | null {
  const before = points.filter((p) => p < defaultIndex);
  return before.at(-1) ?? null;
}
