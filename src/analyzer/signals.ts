import type {
  ParsedTranscript,
  TranscriptRecord,
} from "../transcript-model/index.js";

export type SignalWeight = "high" | "medium" | "low";

export interface Signal {
  recordIndex: number;
  kind: string;
  weight: SignalWeight;
  detail: string;
  /** A user-correction whose text is an explicit start-over/all-wrong reset. */
  strongReset?: boolean;
}

/**
 * Density-changepoint onset placement. Onset
 * selection honors "prefer the latest safe boundary before the bad path; preserve
 * as much valid context as possible" by cutting where contamination-signal density
 * steps UP — concentrated after the cut, clean before it — instead of anchoring at
 * the first signal.
 */
export const MIN_PREFIX_FRACTION = 0.15;
export const DENSITY_WINDOW_RECORDS = 10;
export const SUSTAINED_SIGNAL_SUPPORT = 2;
export const STRONG_EARLY_SUPPORT = 2;

/** Explicit user reset that rescues an early onset past the min-prefix guard. */
const STRONG_RESET_RE =
  /\b(start over|this is all wrong|scrap (this|that|it)|from scratch|delete everything)\b/i;

/** Extract human-readable text from a record's message, regardless of shape. */
export function recordText(rec: TranscriptRecord): string {
  const parsed = rec.parsed;
  if (parsed === null || typeof parsed !== "object") {
    return "";
  }
  const message = (parsed as { message?: unknown }).message;
  if (message === null || typeof message !== "object") {
    // system/meta records may carry a top-level content string.
    const content = (parsed as { content?: unknown }).content;
    return typeof content === "string" ? content : "";
  }
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block === null || typeof block !== "object") continue;
      const b = block as {
        type?: unknown;
        text?: unknown;
        content?: unknown;
      };
      if (b.type === "text" && typeof b.text === "string") {
        parts.push(b.text);
      } else if (b.type === "tool_result" && typeof b.content === "string") {
        parts.push(b.content);
      }
    }
    return parts.join("\n");
  }
  return "";
}

const CORRECTION_RE =
  /\b(no,|that'?s wrong|not what|undo|revert|stop|actually|you misunderstood)\b/i;
const REDESIGN_RE =
  /\b(redesign|refactor the|rewrite|new architecture|instead we should|rip out|start over|from scratch|brand new)\b/i;
const APOLOGY_RE =
  /\b(apolog|my mistake|let me reconsider|that was wrong)\b/i;
const ERROR_RE = /\b(error|fail(ed|ure|s)?|not found|exception|cannot)\b/i;

function firstAssistantWorkIndex(t: ParsedTranscript): number {
  const first = t.records.find((r) => r.type === "assistant");
  return first ? first.index : Number.POSITIVE_INFINITY;
}

/** The assistant record nearest before `index`, if any. */
function precedingAssistant(
  t: ParsedTranscript,
  index: number,
): number | null {
  for (let i = index - 1; i >= 0; i--) {
    if (t.records[i].type === "assistant") return t.records[i].index;
  }
  return null;
}

/**
 * Scored, record-anchored signals from the signal table.
 * Each signal anchors at the record where the contamination onset appears; the
 * boundary detector snaps to the latest legal cut *before* that onset.
 */
export function detectSignals(t: ParsedTranscript): Signal[] {
  const signals: Signal[] = [];
  const assistantWork = firstAssistantWorkIndex(t);

  // First user correction after assistant work (high). The contamination onset
  // is the assistant work being corrected — the assistant record immediately
  // before the correction — so the prefix keeps the user's original request.
  for (const rec of t.records) {
    if (rec.type !== "user" || !rec.isMessage) continue;
    if (rec.index <= assistantWork) continue;
    const text = recordText(rec);
    if (CORRECTION_RE.test(text)) {
      const onset = precedingAssistant(t, rec.index) ?? rec.index;
      signals.push({
        recordIndex: onset,
        kind: "user-correction",
        weight: "high",
        detail: "User correction after assistant work",
        strongReset: STRONG_RESET_RE.test(text),
      });
      break;
    }
  }

  // Repeated failed loop: >= 2 tool_result records with error text (high).
  // Onset is the assistant record that began the loop (before the first error).
  const errorResults = t.records.filter(
    (r) =>
      r.type === "user" &&
      r.toolResultIds.length > 0 &&
      ERROR_RE.test(recordText(r)),
  );
  if (errorResults.length >= 2) {
    const onset =
      precedingAssistant(t, errorResults[0].index) ?? errorResults[0].index;
    signals.push({
      recordIndex: onset,
      kind: "repeated-failed-loop",
      weight: "high",
      detail: `${errorResults.length} failing tool results`,
    });
  }

  // Unrequested redesign/pivot in assistant text (medium).
  for (const rec of t.records) {
    if (rec.type !== "assistant") continue;
    const text = recordText(rec);
    if (REDESIGN_RE.test(text)) {
      const priorUser = t.records.find(
        (r) => r.index < rec.index && r.type === "user" && r.isMessage,
      );
      const requested = priorUser && REDESIGN_RE.test(recordText(priorUser));
      if (!requested) {
        signals.push({
          recordIndex: rec.index,
          kind: "unrequested-redesign",
          weight: "medium",
          detail: "Assistant pivot not requested by the user",
        });
      }
      break;
    }
  }

  // Apology / self-reversal (medium).
  for (const rec of t.records) {
    if (rec.type !== "assistant") continue;
    if (APOLOGY_RE.test(recordText(rec))) {
      signals.push({
        recordIndex: rec.index,
        kind: "apology",
        weight: "medium",
        detail: "Assistant self-reversal",
      });
      break;
    }
  }

  return signals;
}

const weightMass = (w: SignalWeight): number =>
  w === "high" ? 1.0 : w === "medium" ? 0.6 : 0.3;

/**
 * Density-changepoint onset placement. Choose the cut point
 * `k` where contamination-signal density steps UP: signal mass concentrated in the
 * suffix `[k, end)` and comparatively clean prefix `[0, k)`. Returns the chosen
 * onset index, or null when nothing survives. Density earns *selection* only; it
 * never inflates `strength` (that mapping lives in `heuristic.ts`).
 *
 * Deterministic and pure: a function of record indices and the signal set only.
 *
 * Candidate cut points are the integers in `[ceil(MIN_PREFIX_FRACTION * n), n-1]`,
 * plus any early signal onset (below the prefix cutoff) that the min-prefix guard
 * *rescues* — an explicit strong reset, or `>= STRONG_EARLY_SUPPORT` distinct
 * high-weight kinds within one density window. A lone early signal is normal
 * iteration, not contamination onset, so it is not a legal cut.
 *
 * For each candidate `k`:
 *   after(k)  = signal mass in [k, end) / (end - k)
 *   before(k) = signal mass in [0, k)   / k          (0 at k = 0)
 *   score(k)  = after(k) - before(k)
 * The suffix `[k, end)` must carry a minimum "after mass" — at least
 * `min(SUSTAINED_SIGNAL_SUPPORT, totalDistinctKinds)` distinct signal kinds — so a
 * trivial trailing-signal cut cannot win. On a single-kind session the floor
 * relaxes to 1 (one kind is all the session offers); on a multi-kind session the
 * floor is 2, matching CORROBORATION_HIGH.
 *
 * onset = argmax score(k). Ties resolve to the SMALLEST winning `k` (candidates
 * scanned in ascending order, kept only on a strictly-greater score): the smallest
 * `k` is the START of the winning sustained region, so the cut preserves the whole
 * step-up while removing no more prefix than the changepoint justifies.
 *
 * Recovery-awareness is subsumed: an early blip that the session recovered from
 * raises `before(k)` at later cut points AND scores poorly as its own cut (little
 * mass follows it), so it is never chosen over a genuine later step-up.
 */
export function selectOnset(
  signals: Signal[],
  totalRecords: number,
): number | null {
  if (signals.length === 0) return null;
  const end = totalRecords;
  const onsets = [...new Set(signals.map((s) => s.recordIndex))];

  const highKindsInWindow = (from: number): number => {
    const kinds = new Set<string>();
    for (const s of signals) {
      if (
        s.weight === "high" &&
        Math.abs(s.recordIndex - from) < DENSITY_WINDOW_RECORDS
      ) {
        kinds.add(s.kind);
      }
    }
    return kinds.size;
  };

  const prefixCutoff = MIN_PREFIX_FRACTION * totalRecords;
  const rescuedEarly = (i: number): boolean => {
    if (signals.some((s) => s.recordIndex === i && s.strongReset === true)) {
      return true;
    }
    return highKindsInWindow(i) >= STRONG_EARLY_SUPPORT;
  };

  const candidates = new Set<number>();
  for (let k = Math.ceil(prefixCutoff); k <= end - 1; k++) candidates.add(k);
  for (const i of onsets) if (i < prefixCutoff && rescuedEarly(i)) candidates.add(i);

  const totalKinds = new Set(signals.map((s) => s.kind)).size;
  const afterMassFloor = Math.min(SUSTAINED_SIGNAL_SUPPORT, totalKinds);

  const mass = (lo: number, hi: number): number => {
    let m = 0;
    for (const s of signals) {
      if (s.recordIndex >= lo && s.recordIndex < hi) m += weightMass(s.weight);
    }
    return m;
  };
  const kindsIn = (lo: number, hi: number): number => {
    const kinds = new Set<string>();
    for (const s of signals) {
      if (s.recordIndex >= lo && s.recordIndex < hi) kinds.add(s.kind);
    }
    return kinds.size;
  };

  let best: { k: number; score: number } | null = null;
  for (const k of [...candidates].sort((a, b) => a - b)) {
    if (kindsIn(k, end) < afterMassFloor) continue;
    const after = end > k ? mass(k, end) / (end - k) : 0;
    const before = k > 0 ? mass(0, k) / k : 0;
    const score = after - before;
    if (best === null || score > best.score) best = { k, score };
  }

  return best ? best.k : null;
}
