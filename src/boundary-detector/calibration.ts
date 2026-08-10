import type { Confidence, Hints } from "../core/index.js";
import type { BoundaryCandidate } from "../analyzer/index.js";

/**
 * Centralized confidence policy (design choice B): backends emit only a raw
 * per-candidate signal; the detector owns the final confidence label, the
 * force-review flag, and the human-readable reasons. This makes confidence a
 * function of the CONSEQUENCE of the cut (removal fraction, dominant) plus
 * corroboration, margin, and hint agreement — not just the loudest signal.
 */

// cut >= this fraction of conversational impact => cap at medium + force review
// (unless --aggressive). Impact is the maximum of logical-turn, user-turn, and
// estimated-token removal fractions; raw record count is audit-only.
export const REMOVAL_FRACTION_FORCE_REVIEW = 0.6;
// above this fraction, confidence can never reach "high"
export const REMOVAL_FRACTION_HIGH_CAP = 0.35;
// chosen strength must lead the runner-up by this much for "high"
export const MARGIN_STRONG = 0.3;
// distinct supporting signal types required for "high"
export const CORROBORATION_HIGH = 2;
// at least this many supporting signal types for "medium"
export const CORROBORATION_MEDIUM = 1;
// |boundary - hintRegion| <= this counts as hint agreement
export const HINT_AGREEMENT_RECORDS = 3;
// model self-consistency agreementFraction below this forces review + caps at
// medium (additive; absent agreement — the heuristic path — leaves this inert)
export const AGREEMENT_FORCE_REVIEW = 0.5;
// removalFraction below this (strict <) => the cut is trivial, the session is not
// contaminated; the cli POST clean-session gate no-ops. Distinct from the caps
// above: it bounds the *small* end of the removal-fraction axis.
export const CLEAN_REMOVAL_FLOOR = 0.05;

export interface CalibrationInput {
  candidates: BoundaryCandidate[];
  chosen: BoundaryCandidate | null;
  preserveThroughIndex: number;
  totalRecords: number;
  washInvocationIndex: number | null;
  hints: Hints;
  hintRegionIndex: number | null;
  aggressiveExplicit: boolean;
  removalImpact?: {
    logicalTurnFraction: number;
    userTurnFraction: number;
    tokenFraction: number;
  };
  /** Logical-turn distance between the selected boundary and matched hint. */
  hintDistance?: number | null;
  /**
   * Model self-consistency agreementFraction (0–1). ADDITIVE, optional: absent for
   * the heuristic path, which leaves the ladder byte-for-byte unchanged.
   */
  agreement?: number;
}

export interface CalibrationResult {
  confidence: Confidence;
  forceReview: boolean;
  reasons: string[];
  /**
   * ADDITIVE: the already-computed removed/total ratio, surfaced so the cli POST
   * clean-session gate can compare it against CLEAN_REMOVAL_FLOOR without
   * recomputing. Deterministic (index arithmetic only).
   */
  removalFraction: number;
  consequenceFraction: number;
}

/** Map a candidate's raw confidence label to a normalized strength in [0,1]. */
function confidenceToStrength(c: Confidence): number {
  if (c === "high") return 0.9;
  if (c === "medium") return 0.6;
  return 0.3;
}

/**
 * The candidate's normalized strength. Prefers the explicit `strength` field
 * (populated by backends that support it); degrades to mapping the candidate's
 * confidence label when absent, so `margin` is always computable.
 */
function candidateStrength(c: BoundaryCandidate): number {
  return typeof c.strength === "number"
    ? c.strength
    : confidenceToStrength(c.confidence);
}

/** Distinct-signal corroboration for the chosen region; defaults to 1 when absent. */
function candidateSupport(c: BoundaryCandidate | null): number {
  if (c === null) return 1;
  if (
    typeof c.distinctSignalClasses === "number" &&
    c.distinctSignalClasses > 0
  ) {
    return c.distinctSignalClasses;
  }
  return typeof c.support === "number" && c.support > 0 ? c.support : 1;
}

function baseLabel(strength: number): Confidence {
  if (strength >= 0.66) return "high";
  if (strength >= 0.33) return "medium";
  return "low";
}

/**
 * Deterministic confidence ladder:
 * removalFraction gate first (dominant), then downgrade high→medium on
 * margin/corroboration/removal caps, then upgrade medium→high only on
 * hint-agreement + margin + corroboration + low removal. `low` (no signal)
 * always forces review. Reasons accumulate one line per active term.
 */
export function calibrateConfidence(input: CalibrationInput): CalibrationResult {
  const reasons: string[] = [];

  const total = input.totalRecords;
  const effectiveEnd = input.washInvocationIndex ?? total;
  const removedRecords = effectiveEnd - (input.preserveThroughIndex + 1);
  const removalFraction =
    total > 0 ? Math.max(0, removedRecords) / total : 0;
  const impactFractions = input.removalImpact;
  const consequenceFraction = impactFractions
    ? Math.max(
        impactFractions.logicalTurnFraction,
        impactFractions.userTurnFraction,
        impactFractions.tokenFraction,
      )
    : removalFraction;
  const removalStr = consequenceFraction.toFixed(2);

  const chosen = input.chosen;
  const chosenStrength = chosen !== null ? candidateStrength(chosen) : 0;
  const strengths = input.candidates
    .map(candidateStrength)
    .sort((a, b) => b - a);
  const runnerUp = strengths.length > 1 ? strengths[1] : 0;
  const margin = chosenStrength - runnerUp;
  const corroboration = candidateSupport(chosen);

  const hintAgreement = input.hintRegionIndex !== null && (
    input.hintDistance !== undefined && input.hintDistance !== null
      ? input.hintDistance <= HINT_AGREEMENT_RECORDS
      : Math.abs(input.preserveThroughIndex - input.hintRegionIndex) <=
        HINT_AGREEMENT_RECORDS
  );

  let forceReview = false;
  let removalForcesMedium = false;

  // Step 1: base label from the chosen candidate's raw strength.
  let label: Confidence = chosen !== null ? baseLabel(chosenStrength) : "low";

  // Step 2: removalFraction gate (dominant term).
  if (consequenceFraction >= REMOVAL_FRACTION_FORCE_REVIEW) {
    if (input.aggressiveExplicit) {
      reasons.push(
        `removalImpact=${removalStr} ≥ ${REMOVAL_FRACTION_FORCE_REVIEW}: large conversational cut, but --aggressive was passed; force-review override honored`,
      );
    } else {
      forceReview = true;
      removalForcesMedium = true;
      reasons.push(
        `removalImpact=${removalStr} ≥ ${REMOVAL_FRACTION_FORCE_REVIEW}: large conversational cut forces review`,
      );
    }
  } else if (consequenceFraction >= REMOVAL_FRACTION_HIGH_CAP) {
    removalForcesMedium = true;
    reasons.push(
      `removalImpact=${removalStr} ≥ ${REMOVAL_FRACTION_HIGH_CAP}: high withheld`,
    );
  }

  // Step 2a: agreement guard (additive; model self-consistency, A3). Inert when
  // `agreement` is absent (heuristic path) or >= threshold — the ladder is then
  // byte-for-byte the pre-existing behavior.
  if (
    input.agreement !== undefined &&
    input.agreement < AGREEMENT_FORCE_REVIEW
  ) {
    forceReview = true;
    removalForcesMedium = true;
    reasons.push(
      `model agreement=${input.agreement.toFixed(2)} < ${AGREEMENT_FORCE_REVIEW}: samples disagree, review forced`,
    );
  }

  // Step 3: downgrade high -> medium on weak margin/corroboration or a removal cap.
  if (label === "high") {
    const marginTooSmall = margin < MARGIN_STRONG;
    const corroborationTooLow = corroboration < CORROBORATION_HIGH;
    if (marginTooSmall || corroborationTooLow || removalForcesMedium) {
      label = "medium";
      if (corroborationTooLow) {
        reasons.push(
          `corroboration=${corroboration}: single signal type, high withheld`,
        );
      }
      if (marginTooSmall) {
        reasons.push(
          `margin=${margin.toFixed(2)} < ${MARGIN_STRONG}: candidates compete, high withheld`,
        );
      }
    }
  }

  // Step 4: upgrade medium -> high only on hint-agreement + strong margin +
  // corroboration + low removal fraction. Currently reachable only on the
  // heuristic path: `hintRegionIndex` derives from heuristic evidence and is null
  // on the model path, so this upgrade is intentionally inert there.
  if (
    label === "medium" &&
    hintAgreement &&
    margin >= MARGIN_STRONG &&
    corroboration >= CORROBORATION_HIGH &&
    consequenceFraction < REMOVAL_FRACTION_HIGH_CAP
  ) {
    label = "high";
    reasons.push(
      `hint agreement near record ${input.hintRegionIndex}: raised to high`,
    );
  }

  // Step 5: no chosen candidate / no signal -> low always forces review.
  // (When `chosen === null`, Step 1 already set `label = "low"`.)
  if (chosen === null || label === "low") {
    forceReview = true;
    reasons.push("no strong signal: review forced (fallback/conservative)");
  }

  // Corroboration note for medium retained on a single signal type.
  if (
    label === "medium" &&
    corroboration < CORROBORATION_HIGH &&
    !reasons.some((r) => r.startsWith("corroboration="))
  ) {
    reasons.push(
      `corroboration=${corroboration}: single signal type, high withheld`,
    );
  }

  return {
    confidence: label,
    forceReview,
    reasons,
    removalFraction,
    consequenceFraction,
  };
}
