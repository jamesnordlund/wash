import type { ParsedTranscript } from "./types.js";

export function isLegalCutPoint(t: ParsedTranscript, index: number): boolean {
  const k = index;
  if (k < 0 || k >= t.records.length) {
    return false;
  }

  for (const pair of t.toolPairs) {
    if (pair.assistantIndex <= k && k < pair.userIndex) {
      return false;
    }
  }

  for (const span of t.sidechainSpans) {
    if (span.startIndex <= k && k < span.endIndex) {
      return false;
    }
  }

  if (t.washInvocationIndex !== null && k >= t.washInvocationIndex) {
    return false;
  }

  if (!t.records[k].isMessage) {
    return false;
  }

  return true;
}

export function nearestLegalCutBefore(
  t: ParsedTranscript,
  index: number,
): number {
  let k = Math.min(index, t.records.length - 1);
  while (k >= 0) {
    if (isLegalCutPoint(t, k)) {
      return k;
    }
    k -= 1;
  }
  return -1;
}
