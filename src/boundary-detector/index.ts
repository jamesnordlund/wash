import type { WashOptions } from "../core/index.js";
import { WashAbort } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
import { turnToRecordBoundary } from "../transcript-model/index.js";
import type { AnalyzerProposal, BoundaryCandidate } from "../analyzer/index.js";
import type {
  AlternativeBoundary,
  BoundaryDecision,
  DetectDeps,
} from "./types.js";
import {
  earlierLegal,
  laterLegal,
  legalCutPoints,
  snapPreserve,
} from "./candidates.js";
import { calibrateConfidence } from "./calibration.js";

export type {
  Endpoint,
  AlternativeBoundary,
  BoundaryDecision,
  DetectDeps,
} from "./types.js";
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
  return `record ${index} (${rec.type})`;
}

/**
 * The contamination onset: the first contaminated record. Defaults to the
 * earliest boundary candidate; when there is no signal, the onset is the last
 * record so the fallback preserves the most and cuts only the trailing exchange.
 */
function contaminationOnset(
  proposal: AnalyzerProposal,
  t: ParsedTranscript,
): number {
  if (proposal.boundaryCandidates.length === 0) {
    return t.records.length; // fallback: preserve most
  }
  // Model self-consistency path: the consensus candidate (boundaryCandidates[0])
  // is the agreed onset; the other candidates are recorded disagreement clusters,
  // NOT selection candidates. The heuristic/mock path (agreement undefined) keeps
  // the earliest-onset rule byte-for-byte.
  if (proposal.agreement !== undefined) {
    return proposal.boundaryCandidates[0].idealIndex;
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
  const onset = contaminationOnset(proposal, transcript);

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
  const calibration = calibrateConfidence({
    candidates: proposal.boundaryCandidates,
    chosen,
    preserveThroughIndex: defaultIndex,
    totalRecords: transcript.records.length,
    washInvocationIndex: transcript.washInvocationIndex,
    hints: options.hints,
    hintRegionIndex: hintRegionIndex(proposal),
    aggressiveExplicit: options.strategy === "aggressive",
    agreement: proposal.agreement,
  });
  const confidence = calibration.confidence;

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
    });
  }
  if (earlier !== null) {
    alternatives.push({
      boundary_id: "aggressive",
      description: `Preserve through ${summaryAt(transcript, earlier)}`,
      tradeoff: "removes more; risks discarding useful context",
    });
  }

  // Model self-consistency: record the non-consensus onset clusters (the roads the
  // samples disagreed on) as alternatives for the audit. Inert for the
  // heuristic path (agreement undefined).
  if (proposal.agreement !== undefined) {
    for (const alt of proposal.boundaryCandidates.slice(1)) {
      alternatives.push({
        boundary_id: `disagreement-onset-${alt.idealIndex}`,
        description: `A minority of samples proposed onset near ${summaryAt(transcript, alt.idealIndex)}`,
        tradeoff:
          alt.support !== undefined
            ? `${alt.support} of ${proposal.sampleCount ?? "?"} samples agreed on this onset`
            : "samples disagreed on this onset",
      });
    }
  }

  // Flag a compaction that postdates contamination onset, whether it lands in
  // the removed suffix (ci >= removeFrom) or is retained in the preserved prefix
  // (removeFrom > ci > onset) — a post-onset compaction in the prefix is the
  // poisonous case that silently keeps summarized contamination.
  const compactionIndex = transcript.compactionIndices.find(
    (ci) => ci >= removeFrom || ci > onset,
  );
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
    confidence_reasons: calibration.reasons,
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
  };
}

function hasHint(options: WashOptions): boolean {
  const h = options.hints;
  return Boolean(h.free || h.since || h.before || h.after || h.keep || h.avoid);
}

/**
 * The candidate backing the selected boundary: the one at the contamination
 * onset (earliest ideal index). Null when there are no candidates (fallback).
 */
function chosenCandidate(
  proposal: AnalyzerProposal,
  onset: number,
): BoundaryCandidate | null {
  const candidates = proposal.boundaryCandidates;
  if (candidates.length === 0) return null;
  // Model self-consistency: the consensus candidate is boundaryCandidates[0].
  if (proposal.agreement !== undefined) return candidates[0];
  return candidates.find((c) => c.idealIndex === onset) ?? candidates[0];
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
