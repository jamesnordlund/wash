import type { AnalysisView } from "../analyzer/analysis-view.js";
import { eligibleSpan, type SuggestionResult } from "../analyzer/suggestion.js";

/** Audit what was actually rendered, not provider citations or pre-render claim objects. */
export function inspectRenderedExcerpt(view: AnalysisView, result: SuggestionResult) {
  if (result.outcome !== "proposal")
    return { inspectedDrafts: 0, claims: 0, unsupported: 0, unsupportedRate: null };
  const lines = result.renderedExcerpt ? result.renderedExcerpt.split("\n") : [];
  const index = result.onset;
  const eligible =
    result.backend === "pi-model" &&
    result.providerCalls === 1 &&
    Number.isSafeInteger(index) &&
    index > result.cut.index &&
    index < (view.washInvocationIndex ?? view.records.length) &&
    view.legalCuts.some(({ index, id }) => id === result.cut.id && index === result.cut.index) &&
    result.scope.windows.some(({ start, end }) => start <= result.cut.index + 1 && index <= end);
  const span = eligible ? eligibleSpan(view.records[index]) : null;
  const parsed =
    /^(Direct user quote|Tool output \(native error=(true|false)\)) \[record (\d+)(; redacted)?\]: (".*")$/u.exec(
      lines[0] ?? "",
    );
  const supported = Number(
    !!span &&
      !!parsed &&
      (span.role === "user"
        ? parsed[1] === "Direct user quote"
        : parsed[2] === String(span.failed)) &&
      parsed[3] === String(span.index) &&
      Boolean(parsed[4]) === span.redacted &&
      parsed[5] === JSON.stringify(span.text),
  );
  const unsupported = lines.length - supported;
  return {
    inspectedDrafts: 1,
    claims: lines.length,
    unsupported,
    unsupportedRate: lines.length ? unsupported / lines.length : null,
  };
}

export function enforceGrounding({ unsupported }: { unsupported: number }): void {
  if (unsupported !== 0) throw new Error(`unsupported rendered claims: ${unsupported}`);
}

export function scoreSuggestedCut(
  view: AnalysisView,
  result: SuggestionResult,
  label: { acceptableCuts?: readonly string[]; firstOmittedTurns?: readonly [number, number] },
) {
  const contaminated = label.acceptableCuts !== undefined;
  const cut = result.outcome === "proposal" ? result.cut : null;
  const firstOmittedIndex = cut ? cut.index + 1 : null;
  const omittedTurn =
    firstOmittedIndex === null
      ? null
      : (view.logicalTurns.find(
          ({ startIndex, endIndex }) =>
            startIndex <= firstOmittedIndex && endIndex >= firstOmittedIndex,
        )?.turnNumber ?? 0);
  const range = label.firstOmittedTurns;
  const early = range && omittedTurn !== null ? Math.max(0, range[0] - omittedTurn) : null;
  const late = range && omittedTurn !== null ? Math.max(0, omittedTurn - range[1]) : null;
  return {
    contaminated,
    firstOmittedIndex,
    omittedTurn,
    acceptableCut: cut && label.acceptableCuts ? label.acceptableCuts.includes(cut.id) : null,
    cleanFalsePositive: !contaminated && cut !== null,
    contaminatedMiss: contaminated && cut === null,
    early,
    late,
  };
}
