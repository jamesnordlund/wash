import type { WashMode } from "../core/index.js";
import type { AnalyzerProposal } from "../analyzer/index.js";
import type { ReconciliationClause } from "../disk-reconciliation/index.js";
import { lintForbiddenPhrases, lintTruthfulPhrasing } from "./lints.js";
import { redactTailText } from "./redact.js";

/** Per-section item limits. Tightened on regeneration to shrink the tail. */
export interface SectionLimits {
  ruledOutPaths: number;
  negativeConstraints: number;
  verifiedFacts: number;
  openQuestions: number;
  canonicalDirections: number;
  userConstraints: number;
}

export const DEFAULT_LIMITS: SectionLimits = {
  ruledOutPaths: 3,
  negativeConstraints: 3,
  verifiedFacts: 3,
  openQuestions: 2,
  canonicalDirections: 3,
  userConstraints: 4,
};

/** Tighter limits used on the single regeneration pass. */
export const TIGHT_LIMITS: SectionLimits = {
  ruledOutPaths: 1,
  negativeConstraints: 2,
  verifiedFacts: 2,
  openQuestions: 1,
  canonicalDirections: 2,
  userConstraints: 2,
};

const OPEN_INTRO =
  "I want to continue from the current valid project/session context, but I need to steer the work away from a path I have already ruled out.";
const OPEN_NEXT_ACTION =
  "Please re-evaluate from this point and find a different route. Prefer the smallest change that satisfies the original requirement. Before editing, briefly state the plan and the evidence you are using.";
const CLOSED_INTRO =
  "I have already determined the successful route at a high level.";
const CLOSED_NEXT_ACTION =
  "Please continue from this direction and avoid re-opening the ruled-out alternatives unless new evidence requires it.";

function bulletList(items: string[]): string {
  return items.map((item) => `- ${item}`).join("\n");
}

/**
 * Sanitize each transcript-derived item at the render boundary: redact
 * secret-shaped tokens and truncate long/multi-line blobs (F-01), then drop any
 * item that still carries a forbidden phrase (regeneration path).
 */
function cleanItems(items: string[]): string[] {
  return items
    .map(redactTailText)
    .filter(
      (item) =>
        item.length > 0 &&
        lintForbiddenPhrases(item).ok &&
        lintTruthfulPhrasing(item).ok,
    );
}

function ruledOutPaths(proposal: AnalyzerProposal): string[] {
  const fromHypotheses = proposal.failedHypotheses.map((h) => h.text);
  if (fromHypotheses.length > 0) return fromHypotheses;
  return proposal.negativeConstraints;
}

function negativeConstraints(proposal: AnalyzerProposal): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of proposal.negativeConstraints) {
    if (!seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  for (const h of proposal.failedHypotheses) {
    if (!seen.has(h.text)) {
      seen.add(h.text);
      out.push(h.text);
    }
  }
  return out;
}

function verifiedFacts(proposal: AnalyzerProposal): string[] {
  return proposal.verifiedFacts.map((f) => f.text);
}

export function renderOpenTemplate(
  proposal: AnalyzerProposal,
  reconciliation: ReconciliationClause,
  limits: SectionLimits,
  userConstraints: string[] = [],
): string {
  const paths = cleanItems(ruledOutPaths(proposal)).slice(
    0,
    limits.ruledOutPaths,
  );
  const constraints = cleanItems(negativeConstraints(proposal)).slice(
    0,
    limits.negativeConstraints,
  );
  const facts = cleanItems(verifiedFacts(proposal)).slice(
    0,
    limits.verifiedFacts,
  );
  const questions = cleanItems(proposal.openQuestions).slice(
    0,
    limits.openQuestions,
  );

  const blocks: string[] = [OPEN_INTRO];
  const owned = cleanItems(userConstraints).slice(0, limits.userConstraints);
  if (owned.length > 0) {
    blocks.push(`User-owned constraints:\n${bulletList(owned)}`);
  }
  if (paths.length > 0) {
    blocks.push(`I know the following path does not work:\n${bulletList(paths)}`);
  }
  if (constraints.length > 0) {
    blocks.push(`Do not spend more time on:\n${bulletList(constraints)}`);
  }
  if (facts.length > 0) {
    blocks.push(`I know the following facts are relevant:\n${bulletList(facts)}`);
  }
  if (questions.length > 0) {
    blocks.push(`Open questions:\n${bulletList(questions)}`);
  }
  blocks.push(reconciliation.clauseText);
  blocks.push(OPEN_NEXT_ACTION);
  return blocks.join("\n\n");
}

export function renderClosedTemplate(
  proposal: AnalyzerProposal,
  reconciliation: ReconciliationClause,
  limits: SectionLimits,
  evidenceBacked: boolean,
  userConstraints: string[] = [],
): string {
  const directions = evidenceBacked
    ? cleanItems(proposal.resolutionEvidence.evidence).slice(
        0,
        limits.canonicalDirections,
      )
    : [];
  const ruledOut = cleanItems(negativeConstraints(proposal)).slice(
    0,
    limits.negativeConstraints,
  );
  const facts = cleanItems(verifiedFacts(proposal)).slice(
    0,
    limits.verifiedFacts,
  );

  const blocks: string[] = [CLOSED_INTRO];
  const owned = cleanItems(userConstraints).slice(0, limits.userConstraints);
  if (owned.length > 0) {
    blocks.push(`User-owned constraints:\n${bulletList(owned)}`);
  }
  // Canonical direction only when the resolution is evidence-backed.
  if (directions.length > 0) {
    blocks.push(`Use this as the canonical direction:\n${bulletList(directions)}`);
  }
  if (ruledOut.length > 0) {
    blocks.push(`Do not revisit:\n${bulletList(ruledOut)}`);
  }
  if (facts.length > 0) {
    blocks.push(`I know the following facts are relevant:\n${bulletList(facts)}`);
  }
  blocks.push(reconciliation.clauseText);
  blocks.push(CLOSED_NEXT_ACTION);
  return blocks.join("\n\n");
}

/**
 * Resolve auto → closed iff the resolution is backed by strong evidence
 * (tests passed / user confirmed / verified final impl / reverted-and-replaced),
 * else open.
 */
export function resolveAutoMode(
  proposal: AnalyzerProposal,
): Exclude<WashMode, "auto"> {
  const { resolved, evidence } = proposal.resolutionEvidence;
  return resolved && evidence.length > 0 ? "closed" : "open";
}
