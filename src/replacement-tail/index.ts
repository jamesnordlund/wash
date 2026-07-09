import type { WashMode, Logger } from "../core/index.js";
import type { AnalyzerProposal } from "../analyzer/index.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReconciliationClause } from "../disk-reconciliation/index.js";
import {
  DEFAULT_LIMITS,
  TIGHT_LIMITS,
  ASSISTANT_ACKNOWLEDGMENT,
  renderOpenTemplate,
  renderClosedTemplate,
  resolveAutoMode,
  type SectionLimits,
} from "./templates.js";
import {
  FORBIDDEN_ACTIVE_PHRASES,
  lintForbiddenPhrases,
  lintTruthfulPhrasing,
} from "./lints.js";
import { estimateTokens } from "./tokens.js";

export {
  FORBIDDEN_ACTIVE_PHRASES,
  lintForbiddenPhrases,
  lintTruthfulPhrasing,
} from "./lints.js";

export interface ReplacementTail {
  syntheticUserMessage: string;
  syntheticAssistantMessage: string | null;
  recordsWritten: number;
  tokenEstimate: number;
  mode: WashMode;
}

export interface TailDeps {
  logger: Logger;
  tokenCap: number;
}

function evidenceBacked(proposal: AnalyzerProposal): boolean {
  return (
    proposal.resolutionEvidence.resolved &&
    proposal.resolutionEvidence.evidence.length > 0
  );
}

function render(
  resolvedMode: Exclude<WashMode, "auto">,
  proposal: AnalyzerProposal,
  reconciliation: ReconciliationClause,
  limits: SectionLimits,
): string {
  return resolvedMode === "closed"
    ? renderClosedTemplate(proposal, reconciliation, limits, evidenceBacked(proposal))
    : renderOpenTemplate(proposal, reconciliation, limits);
}

/**
 * Build the first-person replacement tail. The rendered skeleton, reconciliation
 * clause, and next-action are always clean; only analyzer-supplied items can carry
 * forbidden phrasing, and those items are filtered during rendering, so a forbidden
 * hit triggers a regeneration that drops the offending items. Over-cap tails
 * regenerate with tighter section limits then hard-truncate to the cap while
 * preserving the skeleton, the reconciliation clause, and the next-action.
 */
export function generateTail(
  decision: BoundaryDecision,
  proposal: AnalyzerProposal,
  reconciliation: ReconciliationClause,
  mode: WashMode,
  deps: TailDeps,
): ReplacementTail {
  const resolvedMode = mode === "auto" ? resolveAutoMode(proposal) : mode;

  let userMessage = render(resolvedMode, proposal, reconciliation, DEFAULT_LIMITS);

  // Forbidden-phrase gate: regenerate (rendering re-filters items), then RE-LINT.
  // Item-sourced phrases are dropped by `cleanItems`, but a forbidden phrase may
  // still originate from an unfiltered source (the reconciliation clause). If the
  // regenerated tail is still dirty we fail closed rather than ship it — the
  // validation gate uses this same lint, so a silent emit would be a bypass.
  if (!lintForbiddenPhrases(userMessage).ok) {
    deps.logger.warn(
      "replacement-tail: forbidden phrase detected; regenerating with filtered items",
    );
    userMessage = render(resolvedMode, proposal, reconciliation, DEFAULT_LIMITS);
    const relint = lintForbiddenPhrases(userMessage);
    if (!relint.ok) {
      throw new Error(
        `replacement-tail: forbidden framing survived regeneration (${relint.hits.join(", ")}); refusing to emit tail`,
      );
    }
  }

  // Truthful-phrasing gate: a fabricated first-person action claim
  // ("I ran the tests") must never ship. `cleanItems` drops such items at render
  // time; if one survives (unfiltered skeleton/clause source), scrub the offending
  // lines from the assembled tail so the claim cannot reach the resumed context.
  if (!lintTruthfulPhrasing(userMessage).ok) {
    deps.logger.warn(
      "replacement-tail: fabricated-action phrasing detected; scrubbing offending lines",
    );
    userMessage = scrubFabricatedLines(userMessage);
  }

  // Token cap: regenerate tighter, then hard-truncate the skeleton-preserving body.
  if (estimateTokens(userMessage) > deps.tokenCap) {
    deps.logger.warn(
      `replacement-tail: over token cap (${estimateTokens(userMessage)} > ${deps.tokenCap}); regenerating`,
    );
    userMessage = render(resolvedMode, proposal, reconciliation, TIGHT_LIMITS);
    if (estimateTokens(userMessage) > deps.tokenCap) {
      userMessage = hardCap(reconciliation, userMessage, deps.tokenCap);
    }
  }

  const assistantMessage = ASSISTANT_ACKNOWLEDGMENT;

  return {
    syntheticUserMessage: userMessage,
    syntheticAssistantMessage: assistantMessage,
    recordsWritten: 2,
    tokenEstimate: estimateTokens(userMessage),
    mode: resolvedMode,
  };
}

/**
 * Remove any line that carries a fabricated first-person action claim.
 * Operates line-by-line so a single bad bullet is dropped without
 * discarding the surrounding truthful framing.
 */
function scrubFabricatedLines(body: string): string {
  return body
    .split("\n")
    .filter((line) => lintTruthfulPhrasing(line).ok)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Last-resort truncation: drop trailing list bullets until under cap, always
 * keeping the intro, the reconciliation clause, and the next-action sentence.
 */
function hardCap(
  reconciliation: ReconciliationClause,
  body: string,
  cap: number,
): string {
  const paragraphs = body.split("\n\n");
  const intro = paragraphs[0] ?? "";
  const nextAction = paragraphs.at(-1) ?? "";

  // Middle blocks (facts/constraints/questions) are droppable, one bullet at a time.
  const lines = paragraphs
    .slice(1, -1)
    .filter((b) => b !== reconciliation.clauseText)
    .join("\n")
    .split("\n");

  const assemble = (middle: string): string =>
    (middle
      ? [intro, middle, reconciliation.clauseText, nextAction]
      : [intro, reconciliation.clauseText, nextAction]
    ).join("\n\n");

  while (lines.length > 0 && estimateTokens(assemble(lines.join("\n"))) > cap) {
    lines.pop();
  }

  return assemble(lines.join("\n").trim());
}
