import { execFile } from "node:child_process";
import type { Logger } from "../core/index.js";
import type { TranscriptRecord } from "../transcript-model/index.js";
import type {
  AnalyzerBackend,
  AnalyzerInput,
  AnalyzerProposal,
  BoundaryCandidate,
} from "./types.js";
import { HeuristicBackend } from "./heuristic.js";
import { recordText } from "./signals.js";
import {
  DEFAULT_SAMPLES,
  MAX_SAMPLES,
  SAMPLE_CONCURRENCY,
  clusterOnsets,
  consensusCluster,
  mapPool,
  sampleOnset,
  type OnsetCluster,
} from "./consistency.js";

export interface ClaudeProcessResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Read-only, out-of-process invocation seam. Injected in
 * tests so the suite never spawns a real `claude`. `args` is an argument array
 * (no shell string — command-injection defense).
 */
export type RunClaudeProcess = (
  args: string[],
  prompt: string,
) => Promise<ClaudeProcessResult>;

const CLAUDE_TIMEOUT_MS = 60000;

/** Default runner: `claude -p --output-format json` via execFile (no shell). */
export const systemRunClaudeProcess: RunClaudeProcess = (args, prompt) =>
  new Promise((resolve) => {
    const child = execFile(
      "claude",
      args,
      { timeout: CLAUDE_TIMEOUT_MS, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          stdout: stdout?.toString() ?? "",
          stderr: stderr?.toString() ?? "",
          code: error && typeof (error as { code?: unknown }).code === "number"
            ? ((error as { code: number }).code)
            : error
              ? 1
              : 0,
        });
      },
    );
    child.stdin?.end(prompt);
  });

const COARSE_THRESHOLD = 200;
const WINDOW = 120;
const OVERLAP = 20;

interface ModelDeps {
  runClaudeProcess: RunClaudeProcess;
  logger: Logger;
  fallback?: AnalyzerBackend;
}

/**
 * Salvage a JSON object from free-form model text. The `result` string from
 * `claude -p --output-format json` may be raw JSON, JSON wrapped in a markdown
 * code fence, or JSON surrounded by prose. Tries, in order: direct parse; strip
 * a leading/trailing code fence then parse; extract the first balanced `{…}`
 * substring then parse. Returns null if nothing parses. Never throws.
 */
export function parseLooseJson(s: string): unknown | null {
  const tryParse = (candidate: string): unknown | null => {
    try {
      return JSON.parse(candidate);
    } catch {
      return null;
    }
  };

  const direct = tryParse(s.trim());
  if (direct !== null) return direct;

  const fenced = stripCodeFence(s);
  if (fenced !== null) {
    const parsed = tryParse(fenced.trim());
    if (parsed !== null) return parsed;
  }

  const block = firstBalancedObject(s);
  if (block !== null) {
    const parsed = tryParse(block);
    if (parsed !== null) return parsed;
  }

  return null;
}

/** Strip a single leading/trailing markdown fence (```json … ``` or ``` … ```). */
function stripCodeFence(s: string): string | null {
  const trimmed = s.trim();
  if (!trimmed.startsWith("```")) return null;
  const firstNewline = trimmed.indexOf("\n");
  if (firstNewline === -1) return null;
  const closing = trimmed.lastIndexOf("```");
  if (closing <= firstNewline) return null;
  return trimmed.slice(firstNewline + 1, closing);
}

/** Extract the first balanced `{…}` substring, respecting strings and escapes. */
function firstBalancedObject(s: string): string | null {
  const start = s.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

/** Concatenate `text` fields from an array of `{type:"text", text}` blocks. */
function textFromBlocks(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const block of value) {
    if (block && typeof block === "object") {
      const b = block as { type?: unknown; text?: unknown };
      if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
    }
  }
  return parts.length > 0 ? parts.join("") : null;
}

function looksLikeProposal(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray((value as Record<string, unknown>).boundaryCandidates)
  );
}

/**
 * Extract a proposal object from realistic CLI output. Parses the outer
 * envelope; if that fails the whole stdout is treated as candidate text. The
 * model's answer lives in `result` (real shape); `content`/`text`/`output` are
 * tolerated too, each as a string, an array of text blocks, or a nested object.
 * Candidate strings are salvaged via `parseLooseJson`. Never throws.
 */
function extractPayload(stdout: string): unknown | null {
  let outer: unknown;
  try {
    outer = JSON.parse(stdout);
  } catch {
    return parseLooseJson(stdout);
  }

  if (looksLikeProposal(outer)) return outer;
  if (outer === null || typeof outer !== "object") {
    return parseLooseJson(stdout);
  }

  const obj = outer as Record<string, unknown>;
  for (const key of ["result", "content", "text", "output"]) {
    const inner = obj[key];
    if (typeof inner === "string") {
      const parsed = parseLooseJson(inner);
      if (parsed && typeof parsed === "object") return parsed;
    } else if (looksLikeProposal(inner)) {
      return inner;
    } else {
      const joined = textFromBlocks(inner);
      if (joined !== null) {
        const parsed = parseLooseJson(joined);
        if (parsed && typeof parsed === "object") return parsed;
      }
    }
  }
  return null;
}

/** Map a tolerant payload onto AnalyzerProposal, or null on shape mismatch. */
function toProposal(payload: unknown): AnalyzerProposal | null {
  if (payload === null || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (!Array.isArray(p.boundaryCandidates)) return null;

  const candidates: BoundaryCandidate[] = [];
  for (const c of p.boundaryCandidates) {
    if (c === null || typeof c !== "object") return null;
    const cc = c as Record<string, unknown>;
    if (typeof cc.idealIndex !== "number") return null;
    const confidence =
      cc.confidence === "high" || cc.confidence === "medium" || cc.confidence === "low"
        ? cc.confidence
        : "medium";
    const evidence = Array.isArray(cc.evidence)
      ? (cc.evidence.filter((e) => typeof e === "string") as string[])
      : [];
    // Calibration fields (design per-backend mapping): strength from the model's
    // own confidence label; support from the count of distinct evidence items.
    const strength =
      confidence === "high" ? 0.9 : confidence === "medium" ? 0.6 : 0.3;
    candidates.push({
      idealIndex: cc.idealIndex,
      confidence,
      summary: typeof cc.summary === "string" ? cc.summary : "",
      evidence,
      strength,
      support: Math.max(1, evidence.length),
    });
  }

  const arr = (v: unknown): [] => (Array.isArray(v) ? (v as []) : []);
  return {
    verifiedFacts: arr(p.verifiedFacts),
    userInstructions: arr(p.userInstructions),
    agentSpeculation: arr(p.agentSpeculation),
    failedHypotheses: arr(p.failedHypotheses),
    refutedHypotheses: arr(p.refutedHypotheses),
    toolObservations: arr(p.toolObservations),
    testResults: arr(p.testResults),
    codeEdits: arr(p.codeEdits),
    revertedEdits: arr(p.revertedEdits),
    openQuestions: arr(p.openQuestions),
    negativeConstraints: arr(p.negativeConstraints),
    boundaryCandidates: candidates,
    resolutionEvidence:
      p.resolutionEvidence &&
      typeof p.resolutionEvidence === "object" &&
      typeof (p.resolutionEvidence as { resolved?: unknown }).resolved === "boolean"
        ? {
            resolved: (p.resolutionEvidence as { resolved: boolean }).resolved,
            evidence: arr((p.resolutionEvidence as { evidence?: unknown }).evidence),
          }
        : { resolved: false, evidence: [] },
    relevantFiles: arr(p.relevantFiles),
  };
}

const SNIPPET_CHARS = 200;
const MAX_CONTENT_CHARS = 12000;

const SCHEMA_BLOCK = `Return ONLY a single JSON object. No prose, no markdown fences.
The object MUST match this schema (a ClassifiedItem is {"text": string, "recordIndex": number, "evidence"?: string}):
{
  "boundaryCandidates": [{"idealIndex": number, "confidence": "high"|"medium"|"low", "summary": string, "evidence": string[]}],
  "verifiedFacts": ClassifiedItem[],
  "userInstructions": ClassifiedItem[],
  "agentSpeculation": ClassifiedItem[],
  "failedHypotheses": ClassifiedItem[],
  "refutedHypotheses": ClassifiedItem[],
  "toolObservations": ClassifiedItem[],
  "testResults": [{"command": string, "result": "pass"|"fail"|"unknown", "recordIndex": number}],
  "codeEdits": ClassifiedItem[],
  "revertedEdits": ClassifiedItem[],
  "openQuestions": string[],
  "negativeConstraints": string[],
  "relevantFiles": string[],
  "resolutionEvidence": {"resolved": boolean, "evidence": string[]}
}
Example:
{"boundaryCandidates":[{"idealIndex":6,"confidence":"medium","summary":"Session pivots into speculative redesign","evidence":["assistant redesigned the API without instruction"]}],"verifiedFacts":[{"text":"the user requested a narrow change","recordIndex":0,"evidence":"user statement"}],"userInstructions":[],"agentSpeculation":[],"failedHypotheses":[],"refutedHypotheses":[],"toolObservations":[],"testResults":[],"codeEdits":[],"revertedEdits":[],"openQuestions":[],"negativeConstraints":[],"relevantFiles":[],"resolutionEvidence":{"resolved":false,"evidence":[]}}`;

const GUIDANCE = `You identify where a coding-agent session BEGINS to be contaminated by a bad path.
Your job is to CLASSIFY, not to decide the cut: return scored candidate onsets with evidence. You are NOT required to cut, and you are NOT the final authority — a deterministic detector chooses the boundary from your candidates. Returning several scored onsets is expected and desirable.
Be conservative: a claim is verified ONLY if backed by a user statement, tool output, test result, file/git state, or explicit final confirmation. Assistant speculation is NEVER verified.
The idealIndex of a boundary candidate is the transcript record index where the contamination onset begins. Where determinable, name a short signal category in the summary/evidence (e.g. user-correction, repeated-failed-loop, unrequested-redesign) so the detector can see WHY.
The eventual replacement tail is a first-person user message ("I have already ruled out ..."); classify negative constraints and open questions with that intent, but do not write the tail here.
Mode "open": the bad path may be unresolved; emphasize ruling it out and re-investigation.
Mode "closed": the correct path may be known; include a canonical direction only if evidence supports it.
Mode "auto": infer open vs. closed from evidence (tests passed, user confirmed, verified final implementation, failed changes reverted).`;

/** The message role, when the record carries one (user/assistant messages). */
function recordRole(rec: TranscriptRecord): string | null {
  const parsed = rec.parsed;
  if (parsed === null || typeof parsed !== "object") return null;
  const message = (parsed as { message?: unknown }).message;
  if (message === null || typeof message !== "object") return null;
  const role = (message as { role?: unknown }).role;
  return typeof role === "string" ? role : null;
}

function snippet(rec: TranscriptRecord): string {
  const text = recordText(rec).replace(/\s+/g, " ").trim();
  return text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS)}…` : text;
}

/**
 * Select which record indices contribute content to the prompt. Short
 * transcripts contribute every record; longer ones draw from `coarseScan`
 * windows, which pin the regions a refinement pass focuses on.
 */
function selectedIndices(input: AnalyzerInput): number[] {
  const windows = coarseScan(input);
  const indices: number[] = [];
  const seen = new Set<number>();
  for (const w of windows) {
    for (let i = w.start; i < w.end; i++) {
      if (!seen.has(i)) {
        seen.add(i);
        indices.push(i);
      }
    }
  }
  return indices.sort((a, b) => a - b);
}

function buildContent(input: AnalyzerInput): string {
  const records = input.transcript.records;
  const lines: string[] = [];
  let total = 0;
  for (const i of selectedIndices(input)) {
    const rec = records[i];
    if (rec === undefined) continue;
    const role = recordRole(rec);
    const label = role ? `${rec.type}/${role}` : rec.type;
    const line = `#${rec.index} ${label}: ${snippet(rec)}`;
    if (total + line.length > MAX_CONTENT_CHARS) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join("\n");
}

function buildPrompt(input: AnalyzerInput, repair: boolean): string {
  const hint = input.hints.free ?? input.hints.avoid ?? "(none)";
  const repairNote = repair
    ? "\nYour previous reply was not valid JSON; return ONLY the JSON object.\n"
    : "";
  return `${GUIDANCE}
${repairNote}${SCHEMA_BLOCK}

Mode: ${input.mode}
User hint: ${hint}

Transcript records (index type[/role]: snippet):
${buildContent(input)}`;
}

/**
 * Chunk long transcripts into overlapping windows (coarse scan). Returned windows
 * pin the regions a refinement pass would focus on.
 */
export function coarseScan(input: AnalyzerInput): { start: number; end: number }[] {
  const n = input.transcript.records.length;
  if (n <= COARSE_THRESHOLD) return [{ start: 0, end: n }];
  const windows: { start: number; end: number }[] = [];
  for (let start = 0; start < n; start += WINDOW - OVERLAP) {
    windows.push({ start, end: Math.min(start + WINDOW, n) });
    if (start + WINDOW >= n) break;
  }
  return windows;
}

export class ClaudeCliBackend implements AnalyzerBackend {
  readonly name = "claude-cli" as const;
  private readonly runClaudeProcess: RunClaudeProcess;
  private readonly logger: Logger;
  private readonly fallback: AnalyzerBackend;

  constructor(deps: ModelDeps) {
    this.runClaudeProcess = deps.runClaudeProcess;
    this.logger = deps.logger;
    this.fallback = deps.fallback ?? new HeuristicBackend();
  }

  private async attempt(
    input: AnalyzerInput,
    repair: boolean,
  ): Promise<AnalyzerProposal | null> {
    const prompt = buildPrompt(input, repair);
    const result = await this.runClaudeProcess(
      ["-p", "--output-format", "json"],
      prompt,
    );
    if (result.code !== 0) return null;
    const payload = extractPayload(result.stdout);
    return toProposal(payload);
  }

  /**
   * One self-consistency sample: a single `claude -p` call, with the existing
   * single-repair semantics applied PER sample (attempt(false), then one
   * attempt(true) on invalid JSON). Returns null when the sample is still
   * invalid after repair — the caller drops it.
   */
  private async sampleOnce(input: AnalyzerInput): Promise<AnalyzerProposal | null> {
    const first = await this.attempt(input, false);
    if (first) return first;
    return this.attempt(input, true);
  }

  async analyze(input: AnalyzerInput): Promise<AnalyzerProposal> {
    const k = Math.min(Math.max(input.samples ?? DEFAULT_SAMPLES, 1), MAX_SAMPLES);

    // K=1 is the legacy single-call path: no ensemble, no agreement field. The
    // aggregation below would degenerate to it, but returning the sample verbatim
    // preserves the exact legacy proposal shape (strength/support per toProposal).
    if (k === 1) {
      const single = await this.sampleOnce(input);
      if (single) return single;
      this.logger.warn(
        "analyzer: model still invalid after repair; falling back to heuristic backend",
      );
      return this.fallback.analyze(input);
    }

    const drawn = await mapPool(
      Array.from({ length: k }),
      SAMPLE_CONCURRENCY,
      () => this.sampleOnce(input),
    );

    // Valid samples that proposed an onset (>=1 candidate). A parsed-but-onsetless
    // sample cannot join any cluster and the clean-session outcome is out of scope,
    // so it does not contribute to the agreement denominator.
    const valid = drawn.filter(
      (p): p is AnalyzerProposal => p !== null && sampleOnset(p) !== null,
    );

    if (valid.length === 0) {
      this.logger.warn(
        "analyzer: all self-consistency samples invalid; falling back to heuristic backend",
      );
      return this.fallback.analyze(input);
    }

    return aggregateConsensus(valid);
  }
}

/**
 * Aggregate valid self-consistency samples into a single proposal: cluster the
 * per-sample onsets, take the largest cluster as consensus (representative =
 * lower-median), emit ONE consensus candidate (strength=agreementFraction,
 * support=clusterSize) plus the other clusters' representatives as lower-strength
 * alternative candidates, and carry the classified items from the consensus-cluster
 * sample nearest the representative. Sets agreement/sampleCount (additive).
 */
function aggregateConsensus(valid: AnalyzerProposal[]): AnalyzerProposal {
  const onsets = valid.map((p) => sampleOnset(p) as number);
  const clusters = clusterOnsets(onsets);
  const consensus = consensusCluster(clusters) as OnsetCluster;
  const validSamples = valid.length;
  const agreement = consensus.onsets.length / validSamples;

  const repProposal = nearestSample(valid, consensus.representative);
  const base = { ...repProposal };

  const consensusEvidence = dedupe(
    valid
      .filter((p) => consensus.onsets.includes(sampleOnset(p) as number))
      .flatMap((p) => (p.boundaryCandidates[0]?.evidence ?? [])),
  );
  const consensusCandidate: BoundaryCandidate = {
    idealIndex: consensus.representative,
    confidence: labelFor(agreement),
    summary:
      chosenCandidateAt(repProposal, consensus.representative)?.summary ??
      "consensus contamination onset",
    evidence:
      consensusEvidence.length > 0
        ? consensusEvidence
        : ["model self-consistency consensus"],
    strength: agreement,
    support: consensus.onsets.length,
  };

  const alternatives: BoundaryCandidate[] = clusters
    .filter((c) => c !== consensus)
    .map((c) => {
      const clusterSample = nearestSample(
        valid.filter((p) =>
          c.onsets.includes(sampleOnset(p) as number),
        ),
        c.representative,
      );
      const strength = c.onsets.length / validSamples;
      return {
        idealIndex: c.representative,
        confidence: labelFor(strength),
        summary:
          chosenCandidateAt(clusterSample, c.representative)?.summary ??
          "non-consensus onset (samples disagreed)",
        evidence: dedupe(clusterSample.boundaryCandidates[0]?.evidence ?? []),
        strength,
        support: c.onsets.length,
      };
    });

  return {
    ...base,
    boundaryCandidates: [consensusCandidate, ...alternatives],
    agreement,
    sampleCount: validSamples,
  };
}

/** The sample whose onset is closest to `target` (ties → earliest onset). */
function nearestSample(
  samples: AnalyzerProposal[],
  target: number,
): AnalyzerProposal {
  let best = samples[0];
  let bestDist = Math.abs((sampleOnset(best) as number) - target);
  for (const p of samples.slice(1)) {
    const onset = sampleOnset(p) as number;
    const dist = Math.abs(onset - target);
    if (dist < bestDist) {
      best = p;
      bestDist = dist;
    }
  }
  return best;
}

/** The candidate in `p` whose idealIndex equals `index`, if any. */
function chosenCandidateAt(
  p: AnalyzerProposal,
  index: number,
): BoundaryCandidate | undefined {
  return p.boundaryCandidates.find((c) => c.idealIndex === index);
}

function dedupe(items: string[]): string[] {
  return [...new Set(items)];
}

/** Map an agreement/strength fraction to a raw confidence label. */
function labelFor(fraction: number): BoundaryCandidate["confidence"] {
  if (fraction >= 0.66) return "high";
  if (fraction >= 0.33) return "medium";
  return "low";
}
