import type { WashOptions } from "../core/index.js";
import { WashAbort } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
import { turnToRecordBoundary } from "../transcript-model/index.js";
import type { AnalyzerProposal, BoundaryCandidate } from "../analyzer/index.js";
import type { AlternativeBoundary, BoundaryDecision, DetectDeps } from "./types.js";
import { earlierLegal, laterLegal, legalCutPoints, snapPreserve } from "./candidates.js";
import { calibrateConfidence } from "./calibration.js";

export type { Endpoint, AlternativeBoundary, BoundaryDecision, DetectDeps } from "./types.js";
export {
  calibrateConfidence,
  REMOVAL_FRACTION_FORCE_REVIEW,
  REMOVAL_FRACTION_HIGH_CAP,
  MARGIN_STRONG,
  CORROBORATION_HIGH,
  CORROBORATION_MEDIUM,
  HINT_AGREEMENT_RECORDS,
  AGREEMENT_FORCE_REVIEW,
  CLEAN_REMOVAL_FLOOR,
} from "./calibration.js";
export type { CalibrationInput, CalibrationResult } from "./calibration.js";

function summaryAt(t: ParsedTranscript, index: number): string {
  if (index < 0 || index >= t.records.length) return "start of transcript";
  const rec = t.records[index];
  return rec ? `record ${index} (${rec.type})` : "start of transcript";
}

export function calculateBoundaryImpact(
  transcript: ParsedTranscript,
  removeFrom: number,
): BoundaryDecision["impact"] {
  const effectiveEnd = transcript.washInvocationIndex ?? transcript.records.length;
  const effectiveRecords = transcript.records.slice(0, effectiveEnd);
  const removedRecords = transcript.records.slice(removeFrom, effectiveEnd);
  const effectiveTurns = transcript.logicalTurns.filter((turn) => turn.startIndex < effectiveEnd);
  const removedLogicalTurns = effectiveTurns.filter((turn) => turn.endIndex >= removeFrom).length;
  const isExternalUser = (record: ParsedTranscript["records"][number]): boolean =>
    record.type === "user" && record.isMessage && record.toolResultIds.length === 0;
  const totalUserTurns = effectiveRecords.filter(isExternalUser).length;
  const removedUserTurns = removedRecords.filter(isExternalUser).length;
  const totalEstimatedTokens = Math.ceil(
    effectiveRecords.reduce((chars, record) => chars + transcriptText(record).length, 0) / 4,
  );
  const removedEstimatedTokens = Math.ceil(
    removedRecords.reduce((chars, record) => chars + transcriptText(record).length, 0) / 4,
  );
  const fraction = (removed: number, total: number): number =>
    total > 0 ? Math.min(1, Math.max(0, removed / total)) : 0;
  return {
    records_removed: removedRecords.length,
    logical_turns_removed: removedLogicalTurns,
    user_turns_removed: removedUserTurns,
    estimated_tokens_removed: removedEstimatedTokens,
    logical_turn_fraction: fraction(removedLogicalTurns, effectiveTurns.length),
    user_turn_fraction: fraction(removedUserTurns, totalUserTurns),
    estimated_token_fraction: fraction(removedEstimatedTokens, totalEstimatedTokens),
  };
}

export function selectReviewedBoundary(
  decision: BoundaryDecision,
  boundaryId: string,
  transcript: ParsedTranscript,
): BoundaryDecision {
  if (boundaryId === "default") return decision;
  const alternative = decision.alternatives.find(
    (candidate) => candidate.boundary_id === boundaryId,
  );
  if (!alternative) throw new Error(`unknown review boundary: ${boundaryId}`);
  const preserve = alternative.preserve_through_index;
  const removeFrom = preserve + 1;
  const effectiveEnd = transcript.washInvocationIndex ?? transcript.records.length;
  const impact = calculateBoundaryImpact(transcript, removeFrom);
  const consequence = Math.max(
    impact.logical_turn_fraction,
    impact.user_turn_fraction,
    impact.estimated_token_fraction,
  );
  return {
    ...decision,
    strategy: "explicit",
    selected_boundary_id: boundaryId,
    force_review: true,
    confidence_reasons: [
      ...decision.confidence_reasons,
      `reviewer selected alternative boundary ${boundaryId}`,
    ],
    preserve_through: { message_index: preserve, summary: summaryAt(transcript, preserve) },
    remove_from: { message_index: removeFrom, summary: summaryAt(transcript, removeFrom) },
    removal_fraction:
      transcript.records.length > 0
        ? Math.max(0, effectiveEnd - removeFrom) / transcript.records.length
        : 0,
    consequence_fraction: consequence,
    impact,
  };
}

/**
 * The contamination onset: the first contaminated record. Defaults to the
 * earliest boundary candidate; when there is no signal, the onset is the last
 * record so the fallback preserves the most and cuts only the trailing exchange.
 */
function contaminationOnset(proposal: AnalyzerProposal, t: ParsedTranscript): number {
  if (proposal.boundaryCandidates.length === 0) {
    return t.records.length; // fallback: preserve most
  }
  // Model self-consistency path: the consensus candidate (boundaryCandidates[0])
  // is the agreed onset; the other candidates are recorded disagreement clusters,
  // NOT selection candidates. The heuristic/mock path (agreement undefined) keeps
  // the earliest-onset rule byte-for-byte.
  if (proposal.agreement !== undefined) {
    return proposal.boundaryCandidates[0]!.idealIndex;
  }
  return Math.min(...proposal.boundaryCandidates.map((c) => c.idealIndex));
}

export function detectBoundary(
  proposal: AnalyzerProposal,
  transcript: ParsedTranscript,
  options: WashOptions,
  deps: DetectDeps,
): BoundaryDecision {
  const points = legalCutPoints(transcript);
  const analyzedOnset = contaminationOnset(proposal, transcript);
  const hintResolution = resolveHintConstraints(transcript, options.hints, analyzedOnset);
  const onset = options.turn === null ? hintResolution.onset : analyzedOnset;

  // --turn N is an explicit override; resolve then snap.
  let idealPreserve: number;
  let strategy: BoundaryDecision["strategy"];
  if (options.turn !== null) {
    idealPreserve = turnToRecordBoundary(transcript, options.turn);
    strategy = "explicit";
  } else {
    idealPreserve = onset - 1;
    strategy = hasHint(options) ? "hinted" : "auto";
  }

  const snapped = snapPreserve(transcript, idealPreserve);
  let defaultIndex = snapped.index;

  // No legal cut at or before the ideal preserve index (e.g. the /wash
  // invocation is the first record). There is no prefix to preserve, so we
  // cannot mint a clone; abort cleanly (exit 3) rather than dereferencing -1.
  if (defaultIndex < 0) {
    throw new WashAbort(
      "no-clone-possible",
      "no legal cut point at or before the boundary; nothing to preserve",
    );
  }

  // Conservative / aggressive shift within legal candidates.
  if (options.strategy === "conservative") {
    const later = laterLegal(points, defaultIndex);
    if (later !== null) defaultIndex = later;
  } else if (options.strategy === "aggressive") {
    const earlier = earlierLegal(points, defaultIndex);
    if (earlier !== null) defaultIndex = earlier;
  }

  const removeFrom = defaultIndex + 1;

  // The candidate backing the selected boundary is the one at the contamination
  // onset (the earliest ideal index); null when there is no signal (fallback).
  const chosen = chosenCandidate(proposal, onset);
  const impact = calculateBoundaryImpact(transcript, removeFrom);
  const matchedHint = hintResolution.matchedIndices[0] ?? hintRegionIndex(proposal);
  const calibration = calibrateConfidence({
    candidates: proposal.boundaryCandidates,
    chosen,
    preserveThroughIndex: defaultIndex,
    totalRecords: transcript.records.length,
    washInvocationIndex: transcript.washInvocationIndex,
    hints: options.hints,
    hintRegionIndex: matchedHint,
    hintDistance:
      matchedHint === null
        ? null
        : Math.abs(
            logicalTurnPosition(transcript, defaultIndex) -
              logicalTurnPosition(transcript, matchedHint),
          ),
    aggressiveExplicit: options.strategy === "aggressive",
    agreement: proposal.agreement,
    removalImpact: {
      logicalTurnFraction: impact.logical_turn_fraction,
      userTurnFraction: impact.user_turn_fraction,
      tokenFraction: impact.estimated_token_fraction,
    },
  });
  const confidence = calibration.confidence;
  const confidenceReasons = [...calibration.reasons, ...hintResolution.reasons];

  const snapAdjustment =
    snapped.from !== snapped.index && snapped.from >= 0
      ? {
          from_index: snapped.from,
          to_index: snapped.index,
          reason: "ideal cut point was illegal; snapped to nearest legal cut",
        }
      : null;

  // Alternatives are ALWAYS computed and recorded (audit completeness): the
  // more-conservative (later legal cut) and more-aggressive (earlier legal cut)
  // boundaries. The CLI decides whether to surface them interactively; the
  // manifest always carries them.
  const alternatives: AlternativeBoundary[] = [];
  const later = laterLegal(points, defaultIndex);
  const earlier = earlierLegal(points, defaultIndex);
  if (later !== null) {
    alternatives.push({
      boundary_id: "conservative",
      description: `Preserve through ${summaryAt(transcript, later)}`,
      tradeoff: "keeps more context; risks retaining some contamination",
      preserve_through_index: later,
    });
  }
  if (earlier !== null) {
    alternatives.push({
      boundary_id: "aggressive",
      description: `Preserve through ${summaryAt(transcript, earlier)}`,
      tradeoff: "removes more; risks discarding useful context",
      preserve_through_index: earlier,
    });
  }

  // Model self-consistency: record the non-consensus onset clusters (the roads the
  // samples disagreed on) as alternatives for the audit. Inert for the
  // heuristic path (agreement undefined).
  if (proposal.agreement !== undefined) {
    for (const alt of proposal.boundaryCandidates.slice(1)) {
      const reviewed = snapPreserve(transcript, alt.idealIndex - 1).index;
      if (reviewed < 0) continue;
      alternatives.push({
        boundary_id: `disagreement-onset-${alt.idealIndex}`,
        description: `A minority of samples proposed onset near ${summaryAt(transcript, alt.idealIndex)}`,
        tradeoff:
          alt.sampleVotes !== undefined
            ? `${alt.sampleVotes} of ${proposal.sampleCount ?? "?"} samples agreed on this onset`
            : "samples disagreed on this onset",
        preserve_through_index: reviewed,
      });
    }
  }

  // Flag a compaction that postdates contamination onset, whether it lands in
  // the removed suffix (ci >= removeFrom) or is retained in the preserved prefix
  // (removeFrom > ci > onset) — a post-onset compaction in the prefix is the
  // poisonous case that silently keeps summarized contamination.
  const compactionIndex = transcript.compactionIndices.find((ci) => ci >= removeFrom || ci > onset);
  const compactionFlag =
    compactionIndex !== undefined
      ? {
          record_index: compactionIndex,
          note: "a compaction record postdates the contamination onset",
        }
      : null;

  const evidence =
    proposal.boundaryCandidates.length > 0
      ? proposal.boundaryCandidates.flatMap((c) => c.evidence)
      : ["no strong signal; preserving the most and cutting the trailing exchange"];

  const risks: string[] = [];
  if (confidence === "low") {
    risks.push("low-confidence boundary; review recommended");
  }
  if (calibration.forceReview && confidence !== "low") {
    risks.push("large/early cut forces review; confirm the boundary");
  }
  if (compactionFlag) {
    risks.push("compaction record postdates onset; boundary shift may be needed");
  }

  deps.logger.info(
    `boundary-detector: preserve_through=${defaultIndex} remove_from=${removeFrom} confidence=${confidence} force_review=${calibration.forceReview}`,
  );

  return {
    strategy,
    selected_boundary_id: "default",
    confidence,
    force_review: calibration.forceReview,
    confidence_reasons: confidenceReasons,
    preserve_through: {
      message_index: defaultIndex,
      summary: summaryAt(transcript, defaultIndex),
    },
    remove_from: {
      message_index: removeFrom,
      summary: summaryAt(transcript, removeFrom),
    },
    evidence,
    risks,
    alternatives,
    snap_adjustment: snapAdjustment,
    compaction_flag: compactionFlag,
    removal_fraction: calibration.removalFraction,
    consequence_fraction: calibration.consequenceFraction,
    impact,
  };
}

interface HintResolution {
  onset: number;
  matchedIndices: number[];
  reasons: string[];
}

function transcriptText(record: ParsedTranscript["records"][number]): string {
  const parsed = record.parsed;
  if (parsed === null || typeof parsed !== "object") return "";
  const message = (parsed as { message?: unknown }).message;
  const value =
    message && typeof message === "object"
      ? (message as { content?: unknown }).content
      : (parsed as { content?: unknown }).content;
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((block) => {
      if (block === null || typeof block !== "object") return "";
      const b = block as { text?: unknown; content?: unknown };
      if (typeof b.text === "string") return b.text;
      return typeof b.content === "string" ? b.content : "";
    })
    .join("\n");
}

function logicalTurnPosition(transcript: ParsedTranscript, recordIndex: number): number {
  const containing = transcript.logicalTurns.find(
    (turn) => recordIndex >= turn.startIndex && recordIndex <= turn.endIndex,
  );
  if (containing) return containing.turnNumber;
  const prior = [...transcript.logicalTurns].reverse().find((turn) => turn.endIndex < recordIndex);
  return prior?.turnNumber ?? 0;
}

function hintTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 2),
  );
}

function semanticMatch(
  transcript: ParsedTranscript,
  text: string,
  preferLast: boolean,
): number | null {
  const wanted = hintTokens(text);
  let best: { index: number; score: number } | null = null;
  for (const record of transcript.records) {
    const available = hintTokens(transcriptText(record));
    let score = 0;
    for (const token of wanted) if (available.has(token)) score++;
    if (
      score > 0 &&
      (best === null || score > best.score || (score === best.score && preferLast))
    ) {
      best = { index: record.index, score };
    }
  }
  return best?.index ?? null;
}

/** Apply each typed hint as a deterministic boundary constraint after matching. */
function resolveHintConstraints(
  transcript: ParsedTranscript,
  hints: WashOptions["hints"],
  initialOnset: number,
): HintResolution {
  let onset = initialOnset;
  const matchedIndices: number[] = [];
  const reasons: string[] = [];
  const apply = (
    name: string,
    text: string | undefined,
    preferLast: boolean,
    constrain: (current: number, matched: number) => number,
  ): void => {
    if (!text) return;
    const matched = semanticMatch(transcript, text, preferLast);
    if (matched === null) {
      reasons.push(`${name} hint had no deterministic transcript match`);
      return;
    }
    matchedIndices.push(matched);
    onset = constrain(onset, matched);
    reasons.push(`${name} hint matched record ${matched} and constrained the boundary`);
  };

  const constrainedLowerBound = (current: number, matched: number): number =>
    current >= transcript.records.length ? matched : Math.max(current, matched);
  apply("--since", hints.since, false, constrainedLowerBound);
  apply("--before", hints.before, false, (current, matched) => Math.min(current, matched));
  apply("--after", hints.after, true, (current, matched) =>
    constrainedLowerBound(current, matched + 1),
  );
  apply("--keep", hints.keep, true, (current, matched) => Math.max(current, matched + 1));
  apply("--avoid", hints.avoid, false, (current, matched) => Math.min(current, matched));

  if (hints.free) {
    const matched = semanticMatch(transcript, hints.free, false);
    if (matched !== null) {
      matchedIndices.push(matched);
      reasons.push(`--hint matched record ${matched} as non-binding context`);
    }
  }
  return { onset, matchedIndices, reasons };
}

function hasHint(options: WashOptions): boolean {
  const h = options.hints;
  return Boolean(h.free || h.since || h.before || h.after || h.keep || h.avoid);
}

/**
 * The candidate backing the selected boundary: the one at the contamination
 * onset (earliest ideal index). Null when there are no candidates (fallback).
 */
function chosenCandidate(proposal: AnalyzerProposal, onset: number): BoundaryCandidate | null {
  const candidates = proposal.boundaryCandidates;
  if (candidates.length === 0) return null;
  // Model self-consistency: the consensus candidate is boundaryCandidates[0].
  if (proposal.agreement !== undefined) return candidates[0]!;
  return candidates.find((c) => c.idealIndex === onset) ?? candidates[0]!;
}

/**
 * The record index a hint matched, if any. The heuristic backend appends a
 * hinted candidate whose evidence cites the hint token-overlap; reuse it as the
 * hint region. Returns null when no hint biased a candidate.
 */
function hintRegionIndex(proposal: AnalyzerProposal): number | null {
  const hinted = proposal.boundaryCandidates.find((c) =>
    c.evidence.some((e) => /hint token-overlap/i.test(e)),
  );
  return hinted ? hinted.idealIndex : null;
}
