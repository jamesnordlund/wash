import { createHash } from "node:crypto";
import type { WashMode, Hints, Logger } from "../core/index.js";
import type { AnalyzerProposal, ClassifiedItem } from "../analyzer/index.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReconciliationClause } from "../disk-reconciliation/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
import { redactTailText } from "./redact.js";
import {
  DEFAULT_LIMITS,
  TIGHT_LIMITS,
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
  claims: EvidenceBackedClaim[];
}

export type TailClaimKind =
  | "verified-fact"
  | "failed-path"
  | "canonical-direction"
  | "user-constraint";

export interface EvidenceBackedClaim {
  id: string;
  kind: TailClaimKind;
  text: string;
  origin: "transcript" | "user-hint" | "reviewer";
  evidence: { recordIndex: number; sourceRecordSha256: string }[];
}

export interface TailClaimEdit {
  claimId: string;
  /** null removes the claim; a string replaces it as reviewer-owned text. */
  text: string | null;
}

export interface TailDeps {
  logger: Logger;
  tokenCap: number;
  transcript?: ParsedTranscript;
  hints?: Hints;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function claim(
  kind: TailClaimKind,
  text: string,
  recordIndices: number[],
  transcript: ParsedTranscript | undefined,
): EvidenceBackedClaim | null {
  if (!transcript || recordIndices.length === 0) return null;
  const evidence = [...new Set(recordIndices)].flatMap((recordIndex) => {
    const record = transcript.records[recordIndex];
    return record
      ? [{ recordIndex, sourceRecordSha256: hashText(record.raw) }]
      : [];
  });
  const clean = redactTailText(text);
  if (
    evidence.length !== new Set(recordIndices).size ||
    clean.length === 0 ||
    !lintForbiddenPhrases(clean).ok ||
    !lintTruthfulPhrasing(clean).ok
  ) return null;
  return {
    id: `${kind}-${hashText(`${kind}\0${clean}\0${evidence.map((e) => e.recordIndex).join(",")}`).slice(0, 12)}`,
    kind,
    text: clean,
    origin: "transcript",
    evidence,
  };
}

function evidenceLinkedProposal(
  proposal: AnalyzerProposal,
  transcript: ParsedTranscript | undefined,
): { proposal: AnalyzerProposal; claims: EvidenceBackedClaim[] } {
  const claims: EvidenceBackedClaim[] = [];
  const backedItems = (
    kind: TailClaimKind,
    items: ClassifiedItem[],
  ): ClassifiedItem[] => items.flatMap((item) => {
    const backed = claim(kind, item.text, [item.recordIndex], transcript);
    if (!backed) return [];
    claims.push(backed);
    return [{ ...item, text: backed.text }];
  });

  const verifiedFacts = backedItems("verified-fact", proposal.verifiedFacts);
  const failedHypotheses = backedItems("failed-path", proposal.failedHypotheses);
  const failedTexts = new Set(failedHypotheses.map((item) => item.text));
  const resolutionRecords = proposal.resolutionEvidence.recordIndices ?? [];
  const canonicalEvidence = proposal.resolutionEvidence.evidence.flatMap((text) => {
    const backed = claim("canonical-direction", text, resolutionRecords, transcript);
    if (!backed) return [];
    claims.push(backed);
    return [backed.text];
  });

  return {
    proposal: {
      ...proposal,
      verifiedFacts,
      failedHypotheses,
      // Free-floating model constraints are not active claims. They survive only
      // when identical to a transcript-linked failed hypothesis.
      negativeConstraints: proposal.negativeConstraints
        .map(redactTailText)
        .filter((text) => failedTexts.has(text)),
      resolutionEvidence: {
        ...proposal.resolutionEvidence,
        resolved: proposal.resolutionEvidence.resolved && canonicalEvidence.length > 0,
        evidence: canonicalEvidence,
      },
    },
    claims,
  };
}

function evidenceBacked(proposal: AnalyzerProposal): boolean {
  return (
    proposal.resolutionEvidence.resolved &&
    proposal.resolutionEvidence.evidence.length > 0
  );
}

function userHintClaims(hints: Hints | undefined): EvidenceBackedClaim[] {
  if (!hints) return [];
  const candidates = [
    hints.keep ? `Preserve: ${hints.keep}` : null,
    hints.avoid ? `Exclude: ${hints.avoid}` : null,
  ];
  return candidates.flatMap((candidate) => {
    if (!candidate) return [];
    const clean = redactTailText(candidate);
    if (
      clean.length === 0 ||
      !lintForbiddenPhrases(clean).ok ||
      !lintTruthfulPhrasing(clean).ok
    ) return [];
    return [{
      id: `user-constraint-${hashText(clean).slice(0, 12)}`,
      kind: "user-constraint" as const,
      text: clean,
      origin: "user-hint" as const,
      evidence: [],
    }];
  });
}

function render(
  resolvedMode: Exclude<WashMode, "auto">,
  proposal: AnalyzerProposal,
  reconciliation: ReconciliationClause,
  limits: SectionLimits,
  constraints: string[],
): string {
  return resolvedMode === "closed"
    ? renderClosedTemplate(
        proposal,
        reconciliation,
        limits,
        evidenceBacked(proposal),
        constraints,
      )
    : renderOpenTemplate(proposal, reconciliation, limits, constraints);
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
  const linked = evidenceLinkedProposal(proposal, deps.transcript);
  const hintClaims = userHintClaims(deps.hints);
  const userConstraints = hintClaims.map((item) => item.text);
  const supportedProposal = linked.proposal;
  const resolvedMode = mode === "auto" ? resolveAutoMode(supportedProposal) : mode;

  let userMessage = render(
    resolvedMode,
    supportedProposal,
    reconciliation,
    DEFAULT_LIMITS,
    userConstraints,
  );

  // Forbidden-phrase gate: regenerate (rendering re-filters items), then RE-LINT.
  // Item-sourced phrases are dropped by `cleanItems`, but a forbidden phrase may
  // still originate from an unfiltered source (the reconciliation clause). If the
  // regenerated tail is still dirty we fail closed rather than ship it — the
  // validation gate uses this same lint, so a silent emit would be a bypass.
  if (!lintForbiddenPhrases(userMessage).ok) {
    deps.logger.warn(
      "replacement-tail: forbidden phrase detected; regenerating with filtered items",
    );
    userMessage = render(
      resolvedMode,
      supportedProposal,
      reconciliation,
      DEFAULT_LIMITS,
      userConstraints,
    );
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
    userMessage = render(
      resolvedMode,
      supportedProposal,
      reconciliation,
      TIGHT_LIMITS,
      userConstraints,
    );
    if (estimateTokens(userMessage) > deps.tokenCap) {
      userMessage = hardCap(reconciliation, userMessage, deps.tokenCap);
    }
  }

  return {
    syntheticUserMessage: userMessage,
    // End on the real corrective user turn. A fabricated assistant
    // acknowledgment is not part of the native conversation and would become
    // an invented resume leaf.
    syntheticAssistantMessage: null,
    recordsWritten: 1,
    tokenEstimate: estimateTokens(userMessage),
    mode: resolvedMode,
    claims: [...linked.claims, ...hintClaims]
      .filter((item) => userMessage.includes(item.text)),
  };
}

/** Apply explicit reviewer edits without pretending edited prose came from the transcript. */
export function applyTailReview(
  tail: ReplacementTail,
  edits: TailClaimEdit[],
  tokenCap: number,
): ReplacementTail {
  let body = tail.syntheticUserMessage;
  let claims = [...tail.claims];
  for (const edit of edits) {
    const existing = claims.find((claim) => claim.id === edit.claimId);
    if (!existing) throw new Error(`unknown review claim: ${edit.claimId}`);
    if (edit.text === null) {
      body = body.replace(`- ${existing.text}`, "");
      claims = claims.filter((claim) => claim.id !== existing.id);
      continue;
    }
    const clean = redactTailText(edit.text);
    if (
      clean.length === 0 ||
      !lintForbiddenPhrases(clean).ok ||
      !lintTruthfulPhrasing(clean).ok
    ) {
      throw new Error(`review edit for ${edit.claimId} is empty or unsafe`);
    }
    body = body.replace(existing.text, clean);
    claims = claims.map((claim) => claim.id === existing.id
      ? {
          ...claim,
          id: `reviewer-${hashText(`${claim.kind}\0${clean}`).slice(0, 12)}`,
          text: clean,
          origin: "reviewer" as const,
          evidence: [],
        }
      : claim);
  }
  body = body
    .split("\n\n")
    .filter((block) => {
      if (!/^(I know the following path does not work|Do not spend more time on|Do not revisit|I know the following facts are relevant|Use this as the canonical direction|User-owned constraints):/.test(block)) {
        return true;
      }
      return /\n-\s+\S/.test(block);
    })
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const tokenEstimate = estimateTokens(body);
  if (tokenEstimate > tokenCap) {
    throw new Error(`reviewed replacement tail exceeds token cap (${tokenEstimate} > ${tokenCap})`);
  }
  return { ...tail, syntheticUserMessage: body, tokenEstimate, claims };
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
