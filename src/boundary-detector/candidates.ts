import type { ParsedTranscript } from "../transcript-model/index.js";
import {
  isLegalCutPoint,
  nearestLegalCutBefore,
} from "../transcript-model/index.js";

/** All legal preserve boundaries in ascending order. */
export function legalCutPoints(t: ParsedTranscript): number[] {
  const points: number[] = [];
  for (let k = 0; k < t.records.length; k++) {
    if (isLegalCutPoint(t, k)) points.push(k);
  }
  return points;
}

/**
 * Snap an ideal preserve index to the nearest legal cut at or before it. The
 * preserve boundary keeps records 0..k inclusive; contamination onset lives at
 * `onset`, so we preserve no more than `onset - 1` (never retain contamination).
 */
export function snapPreserve(
  t: ParsedTranscript,
  idealPreserve: number,
): { index: number; from: number } {
  const from = idealPreserve;
  const index = nearestLegalCutBefore(t, idealPreserve);
  return { index, from };
}

/**
 * Latest legal cut at or after `defaultIndex` (conservative — larger prefix),
 * still legal and before /wash.
 */
export function laterLegal(
  points: number[],
  defaultIndex: number,
): number | null {
  const after = points.filter((p) => p > defaultIndex);
  return after.length > 0 ? after[0] : null;
}

/** Earliest legal cut at or before `defaultIndex` (aggressive — smaller prefix). */
export function earlierLegal(
  points: number[],
  defaultIndex: number,
): number | null {
  const before = points.filter((p) => p < defaultIndex);
  return before.length > 0 ? before[before.length - 1] : null;
}
