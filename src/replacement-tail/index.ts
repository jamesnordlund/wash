import { createHash } from "node:crypto";
import { redactSecrets, WashAbort, type WashMode, type Hints } from "../core/index.js";
import type { AnalyzerProposal } from "../analyzer/index.js";
import type { ReconciliationClause } from "../disk-reconciliation/index.js";
import type { ParsedTranscript, TranscriptRecord } from "../transcript-model/index.js";
import { redactTailText } from "./redact.js";
import { renderDraft, supportedDirection, type TailDraft } from "./templates.js";
import { lintForbiddenPhrases, lintTruthfulPhrasing } from "./lints.js";
import { estimateTokens } from "./tokens.js";

export { FORBIDDEN_ACTIVE_PHRASES, lintForbiddenPhrases, lintTruthfulPhrasing } from "./lints.js";

export interface ReplacementTail {
  syntheticUserMessage: string;
  syntheticAssistantMessage: string | null;
  recordsWritten: number;
  tokenEstimate: number;
  mode: WashMode;
  claims: EvidenceBackedClaim[];
}

export type TailClaimKind =
  "verified-fact" | "failed-path" | "canonical-direction" | "user-constraint";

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
  tokenCap: number;
  transcript?: ParsedTranscript;
  hints?: Hints;
}

function hashText(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function safeItem(text: string): boolean {
  return text.length > 0 && lintForbiddenPhrases(text).ok && lintTruthfulPhrasing(text).ok;
}

function cleanItem(text: string): string {
  return redactTailText(text.replace(/[\r\u2028\u2029]/g, "\n"));
}

function confirmsDirection(record: TranscriptRecord, direction: string): boolean {
  if (
    record.type !== "user" ||
    record.isMeta ||
    record.isSidechain ||
    record.isCompaction ||
    record.isSlashCommandActivity ||
    record.toolResultIds.length
  )
    return false;
  const message = (record.parsed as { message?: { role?: unknown; content?: unknown } } | null)
    ?.message;
  if (message?.role !== "user") return false;
  const { content } = message;
  const text =
    Array.isArray(content) && content.length === 1 && content[0]?.type === "text"
      ? content[0].text
      : content;
  if (typeof text !== "string" || /[\r\n\u2028\u2029]/.test(text.trim())) return false;

  // Require a whole, explicit confirmation. Truncated excerpts and test
  // summaries cannot establish endorsement of an implementation direction.
  const match = /^I confirm this is the successful direction: ([a-z].*)$/i.exec(
    redactSecrets(text.trim()),
  );
  return (
    match?.[1] === direction &&
    !/[^ -~]|[?!;:]|\.(?=\s)/.test(direction) &&
    !/\b(?:no|not|never|\w+n't|cannot|if|unless|when|until|assuming|provided|but|except|example|might|could|would)\b/i.test(
      direction,
    )
  );
}

function transcriptClaims(
  kind: TailClaimKind,
  items: { text: string; recordIndices: number[] }[],
  transcript: ParsedTranscript | undefined,
): EvidenceBackedClaim[] {
  if (!transcript) return [];
  const byText = new Map<string, Map<number, string>>();
  for (const item of items) {
    const clean = cleanItem(item.text);
    if (!safeItem(clean) || !item.recordIndices.length) continue;
    const sources = item.recordIndices.flatMap((index) => {
      const record = transcript.records[index];
      return record ? [{ index, record }] : [];
    });
    if (sources.length !== item.recordIndices.length) continue;

    const evidence = byText.get(clean) ?? new Map<number, string>();
    for (const { index, record } of sources) {
      if (kind === "canonical-direction" && !confirmsDirection(record, clean)) continue;
      if (!evidence.has(index)) evidence.set(index, hashText(record.raw));
    }
    if (evidence.size > 0) byText.set(clean, evidence);
  }

  return Array.from(byText, ([text, sources]) => ({
    id: `${kind}-${hashText(`${kind}\0${text}\0${[...sources.keys()].join(",")}`).slice(0, 12)}`,
    kind,
    text,
    origin: "transcript",
    evidence: Array.from(sources, ([recordIndex, sourceRecordSha256]) => ({
      recordIndex,
      sourceRecordSha256,
    })),
  }));
}

function userHintClaims(hints: Hints | undefined): EvidenceBackedClaim[] {
  const candidates = [
    hints?.keep ? `Preserve: ${hints.keep}` : "",
    hints?.avoid ? `Exclude: ${hints.avoid}` : "",
  ];
  return candidates
    .map(cleanItem)
    .filter(safeItem)
    .map((text) => ({
      id: `user-constraint-${hashText(text).slice(0, 12)}`,
      kind: "user-constraint",
      text,
      origin: "user-hint",
      evidence: [],
    }));
}

interface GeneratedTail extends ReplacementTail {
  draft: TailDraft;
}

function abortTail(message: string): never {
  throw new WashAbort("no-clone-possible", `replacement-tail: ${message}`);
}

function assertSafeFraming(text: string): void {
  const { ok, hits } = lintForbiddenPhrases(text);
  if (!ok) abortTail(`forbidden framing (${hits.join(", ")})`);
}

function renderTail(draft: TailDraft, { body, claims, mode } = renderDraft(draft)): GeneratedTail {
  assertSafeFraming(body);
  if (!lintTruthfulPhrasing(body).ok) abortTail("fabricated-action phrasing");
  return {
    draft,
    syntheticUserMessage: body,
    syntheticAssistantMessage: null,
    recordsWritten: 1,
    tokenEstimate: estimateTokens(body),
    mode,
    claims,
  };
}

function uniqueDraft(draft: TailDraft): TailDraft {
  // Section order gives user constraints and supported directions first claim on wording.
  const seen = new Set<string>();
  function first(text: string): boolean {
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  }
  return {
    ...draft,
    sections: draft.sections.map(({ kind, claims }) => ({
      kind,
      claims: (kind === "canonical-direction"
        ? [
            ...claims.filter(supportedDirection),
            ...claims.filter((item) => !supportedDirection(item)),
          ]
        : claims
      ).filter(({ text }) => first(text)),
    })),
    questions: draft.questions.filter(first),
  };
}

export function generateTail(
  proposal: AnalyzerProposal,
  reconciliation: ReconciliationClause,
  mode: WashMode,
  deps: TailDeps,
): GeneratedTail {
  const resolution = proposal.resolutionEvidence;
  const directions =
    mode !== "open" && resolution.resolved
      ? transcriptClaims(
          "canonical-direction",
          resolution.evidence.map((text) => ({
            text,
            recordIndices: resolution.recordIndices ?? [],
          })),
          deps.transcript,
        )
      : [];
  const sections: TailDraft["sections"] = [
    { kind: "user-constraint", claims: userHintClaims(deps.hints) },
    { kind: "canonical-direction", claims: directions },
  ];
  for (const [kind, items] of [
    ["failed-path", proposal.failedHypotheses],
    ["verified-fact", proposal.verifiedFacts],
  ] as const) {
    const claims = transcriptClaims(
      kind,
      items.map(({ text, recordIndex }) => ({ text, recordIndices: [recordIndex] })),
      deps.transcript,
    );
    sections.push({ kind, claims });
  }

  // Keep reconciliation framing checks even when optional entries are trimmed.
  assertSafeFraming(reconciliation.clauseText);
  const safeClause = reconciliation.clauseText
    .split("\n")
    .filter((line) => lintTruthfulPhrasing(line).ok)
    .join("\n")
    .trim();
  const draft = uniqueDraft({
    mode,
    reconciliation: safeClause || "Verify the working tree and reconcile any remaining changes.",
    sections,
    questions: mode === "closed" ? [] : proposal.openQuestions.map(cleanItem).filter(safeItem),
  });
  draft.sections = draft.sections
    .filter(({ claims }) => claims.length > 0)
    .map(({ kind, claims }) => ({ kind, claims: claims.slice(0, 3) }));
  draft.questions = draft.questions.slice(0, 2);

  // Fit whole entries from the end of the draft.
  let fitted = renderDraft(draft);
  if (fitted.mode === "closed") draft.questions = [];
  let tokens = estimateTokens(fitted.body);
  while (tokens > deps.tokenCap) {
    const lastSection = draft.sections.at(-1);
    if (draft.questions.length > 0) draft.questions.pop();
    else if (lastSection && lastSection.claims.length > 1) lastSection.claims.pop();
    else if (lastSection) draft.sections.pop();
    else abortTail(`minimum message exceeds token cap (${tokens} > ${deps.tokenCap})`);
    fitted = renderDraft(draft);
    tokens = estimateTokens(fitted.body);
  }

  return renderTail(draft, fitted);
}

/** Apply review only to the fitted entries. IDs stay stable when wording or ownership changes. */
export function applyTailReview(
  tail: GeneratedTail,
  edits: TailClaimEdit[],
  tokenCap: number,
): GeneratedTail {
  const editById = new Map(edits.map(({ claimId, text }) => [claimId, text]));
  if (editById.size !== edits.length) abortTail("duplicate review claim edit");
  for (const claimId of editById.keys()) {
    if (!tail.claims.some((item) => item.id === claimId)) {
      abortTail(`unknown review claim: ${claimId}`);
    }
  }

  const sections = tail.draft.sections.map(({ kind, claims }) => ({
    kind,
    claims: claims.flatMap((item): EvidenceBackedClaim[] => {
      const edit = editById.get(item.id);
      if (edit === undefined) return [item];
      if (edit === null) return [];

      const text = redactSecrets(edit).trim();
      if (/[\r\n\u2028\u2029]/.test(edit) || !safeItem(text)) {
        abortTail(`review edit for ${item.id} is empty or unsafe`);
      }
      return [{ ...item, text, origin: "reviewer", evidence: [] }];
    }),
  }));
  const wording = [
    ...sections.flatMap(({ claims }) => claims.map(({ text }) => text)),
    ...tail.draft.questions,
  ];
  if (new Set(wording).size !== wording.length) {
    abortTail("review leaves duplicate wording across claims or open questions");
  }
  const reviewed = renderTail({ ...tail.draft, sections });
  if (reviewed.tokenEstimate > tokenCap) {
    abortTail(
      `reviewed replacement tail exceeds token cap (${reviewed.tokenEstimate} > ${tokenCap})`,
    );
  }
  return reviewed;
}
