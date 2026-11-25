import type { Confidence } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";
import type {
  AnalyzerBackend,
  AnalyzerInput,
  AnalyzerProposal,
  BoundaryCandidate,
  ClassifiedItem,
  Hints,
} from "./types.js";
import { detectSignals, recordText, selectOnset, type Signal } from "./signals.js";

const TEST_PASS_RE = /\b(all tests? pass|tests? passed|passing|\bpass(ed)?\b)\b/i;
const TEST_FAIL_RE = /\b(test(s)? fail|failing|failed|error)\b/i;
const CONFIRM_RE = /\b(confirmed|that fixed it|works now|looks good|thanks|correct)\b/i;
const REVERT_RE = /\b(revert(ed)?|undo|rolled back|discard(ed)?)\b/i;

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

/** Highest-severity weight among signals in a region maps to a confidence. */
function scoreConfidence(signals: Signal[]): Confidence {
  if (signals.length === 0) return "low";
  const highs = signals.filter((s) => s.weight === "high");
  const others = signals.filter((s) => s.weight !== "high");
  if (highs.length === 1 && others.length === 0) return "high";
  if (highs.length >= 1) return "medium";
  if (signals.some((s) => s.weight === "medium")) return "medium";
  return "low";
}

/**
 * Conservative classification: a claim is `verified` only when
 * backed by a user statement, tool output, test result, file/git evidence, or a
 * final confirmation. Assistant speculation is never promoted to verified.
 */
function classify(t: ParsedTranscript): {
  verifiedFacts: ClassifiedItem[];
  userInstructions: ClassifiedItem[];
  agentSpeculation: ClassifiedItem[];
  toolObservations: ClassifiedItem[];
  testResults: AnalyzerProposal["testResults"];
  resolutionEvidence: { resolved: boolean; evidence: string[]; recordIndices: number[] };
} {
  const verifiedFacts: ClassifiedItem[] = [];
  const userInstructions: ClassifiedItem[] = [];
  const agentSpeculation: ClassifiedItem[] = [];
  const toolObservations: ClassifiedItem[] = [];
  const testResults: AnalyzerProposal["testResults"] = [];
  const evidence: string[] = [];
  const evidenceRecords = new Set<number>();
  let resolved = false;

  for (const rec of t.records) {
    const text = recordText(rec).trim();
    if (text === "") continue;

    if (rec.type === "user" && rec.isMessage) {
      if (rec.toolResultIds.length > 0) {
        // Tool output turn — verifiable observation.
        const out = recordText(rec);
        toolObservations.push({ text: out, recordIndex: rec.index, evidence: "tool_result" });
        if (TEST_PASS_RE.test(out) && !TEST_FAIL_RE.test(out)) {
          testResults.push({ command: "test", result: "pass", recordIndex: rec.index });
          verifiedFacts.push({
            text: out,
            recordIndex: rec.index,
            evidence: "tool output (test pass)",
          });
          evidence.push("tests passed");
          evidenceRecords.add(rec.index);
          resolved = true;
        } else if (TEST_FAIL_RE.test(out)) {
          testResults.push({ command: "test", result: "fail", recordIndex: rec.index });
        }
      } else {
        // A user statement is authoritative.
        userInstructions.push({ text, recordIndex: rec.index, evidence: "user statement" });
        verifiedFacts.push({ text, recordIndex: rec.index, evidence: "user statement" });
        if (CONFIRM_RE.test(text)) {
          resolved = true;
          evidence.push("user confirmation");
          evidenceRecords.add(rec.index);
        }
      }
    } else if (rec.type === "assistant") {
      // Assistant prose is speculation unless corroborated elsewhere.
      agentSpeculation.push({ text, recordIndex: rec.index, evidence: "assistant assertion" });
    }
  }

  return {
    verifiedFacts,
    userInstructions,
    agentSpeculation,
    toolObservations,
    testResults,
    resolutionEvidence: {
      resolved,
      evidence,
      recordIndices: [...evidenceRecords],
    },
  };
}

function extractRelevantFiles(t: ParsedTranscript): string[] {
  const files = new Set<string>();
  const re = /([\w./-]+\.(ts|tsx|js|jsx|py|go|rs|json|md|txt|yml|yaml))/gi;
  for (const rec of t.records) {
    const text = recordText(rec);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      files.add(m[1]!);
    }
  }
  return [...files];
}

/**
 * Bias signal onset by binding hints. Free-form context is intentionally not a
 * contamination signal. `--avoid`/`--since`/`--after` pull the onset toward the
 * hinted concept; `--keep`/`--before` protect later records.
 */
function applyHintBias(
  candidates: BoundaryCandidate[],
  t: ParsedTranscript,
  hints: Hints,
): BoundaryCandidate[] {
  const avoidHint = hints.avoid ?? hints.since ?? hints.after;
  const keepHint = hints.keep ?? hints.before;

  if (avoidHint) {
    const tokens = tokenize(avoidHint);
    let best: { index: number; score: number } | null = null;
    for (const rec of t.records) {
      const score = overlap(tokens, tokenize(recordText(rec)));
      if (score > 0 && (best === null || score > best.score)) {
        best = { index: rec.index, score };
      }
    }
    if (best) {
      candidates.push({
        idealIndex: best.index,
        confidence: "medium",
        summary: `Hinted onset near "${avoidHint}"`,
        evidence: [`hint token-overlap at record ${best.index}`],
      });
    }
  }

  if (keepHint) {
    const tokens = tokenize(keepHint);
    let matched: number | null = null;
    for (const rec of t.records) {
      if (overlap(tokens, tokenize(recordText(rec))) > 0) {
        matched = rec.index;
      }
    }
    if (matched !== null) {
      // Drop candidates that would remove the kept concept.
      const kept = matched;
      return candidates.filter((c) => c.idealIndex >= kept);
    }
  }

  return candidates;
}

export class HeuristicBackend implements AnalyzerBackend {
  readonly name = "heuristic" as const;

  analyze(input: AnalyzerInput): Promise<AnalyzerProposal> {
    const t = input.transcript;
    const signals = detectSignals(t);

    const {
      verifiedFacts,
      userInstructions,
      agentSpeculation,
      toolObservations,
      testResults,
      resolutionEvidence,
    } = classify(t);

    const weightStrength = (w: Signal["weight"]): number =>
      w === "high" ? 1.0 : w === "medium" ? 0.6 : 0.3;

    // Density-changepoint onset placement: the min-prefix
    // guard and the signal-density step-up decide WHERE onset anchors.
    // `strength`/`support` are unchanged — density earns selection, not strength.
    const chosen = selectOnset(signals, t.records.length);

    // The chosen cut `k` need not coincide with a signal index; the region it
    // anchors is the contaminated suffix `[k, end)`. `strength` is the strongest
    // signal weight in that suffix; `support` is its distinct-kind count.
    const buildCandidate = (index: number): BoundaryCandidate => {
      const region = signals.filter((s) => s.recordIndex >= index);
      const first = region[0];
      if (!first) throw new Error(`no signal exists at or after onset ${index}`);
      return {
        idealIndex: index,
        confidence: region.some((r) => r.weight === "high") ? "high" : "medium",
        summary: first.detail,
        evidence: region.map((r) => `${r.kind} at record ${r.recordIndex}`),
        strength: Math.max(...region.map((r) => weightStrength(r.weight))),
        support: new Set(region.map((r) => r.kind)).size,
        distinctSignalClasses: new Set(region.map((r) => r.kind)).size,
      };
    };

    // Emit the chosen latest-safe onset as the sole selection candidate: the
    // deterministic detector anchors the heuristic boundary at the earliest
    // candidate onset, so surfacing the demoted/earlier onsets here would drag
    // the cut back to the first signal — the exact behavior this avoids.
    // The detector still computes conservative/aggressive alternatives (earlier
    // and later LEGAL cut points) independently, so --review keeps its choices.
    let candidates: BoundaryCandidate[] = chosen !== null ? [buildCandidate(chosen)] : [];

    candidates = applyHintBias(candidates, t, input.hints);

    const failedHypotheses: ClassifiedItem[] = agentSpeculation.filter((s) =>
      /\b(rewrite|rip out|from scratch|brand new|start over|delete)\b/i.test(s.text),
    );
    const revertedEdits: ClassifiedItem[] = t.records
      .filter((r) => r.type === "user" && REVERT_RE.test(recordText(r)))
      .map((r) => ({
        text: recordText(r).trim(),
        recordIndex: r.index,
        evidence: "revert statement",
      }));

    const negativeConstraints = failedHypotheses.map((f) => f.text);
    const openQuestions = resolutionEvidence.resolved
      ? []
      : agentSpeculation
          .filter((s) => /\b(unclear|not (certain|sure)|might be|unknown)\b/i.test(s.text))
          .map((s) => s.text);

    const confidence = scoreConfidence(signals);
    // Deduplicate boundary candidates by ideal index, keeping strongest.
    const seen = new Map<number, BoundaryCandidate>();
    for (const c of candidates) {
      const existing = seen.get(c.idealIndex);
      if (!existing || c.confidence === "high") seen.set(c.idealIndex, c);
    }
    let boundaryCandidates = [...seen.values()].sort((a, b) => a.idealIndex - b.idealIndex);
    if (boundaryCandidates.length > 0 && confidence !== "high") {
      boundaryCandidates = boundaryCandidates.map((c) => ({
        ...c,
        confidence,
      }));
    }

    const proposal: AnalyzerProposal = {
      verifiedFacts,
      userInstructions,
      agentSpeculation,
      failedHypotheses,
      refutedHypotheses: [],
      toolObservations,
      testResults,
      codeEdits: [],
      revertedEdits,
      openQuestions,
      negativeConstraints,
      boundaryCandidates,
      resolutionEvidence,
      relevantFiles: extractRelevantFiles(t),
    };
    return Promise.resolve(proposal);
  }
}
