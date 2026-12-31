import type { Confidence, WashMode, Hints, Logger } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";

export type { Hints };

interface RepoState {
  branch: string | null;
  /** null if unavailable, empty if no changes were observed, otherwise a path-free summary. */
  git_status: string | null;
  /** Exact repository-root-relative paths. Escape separately for display. */
  changed_files: string[];
  recent_commits: string[];
  /** True when a valid workspace snapshot confirmed a Git worktree. */
  isRepo: boolean;
}

export interface AnalyzerInput {
  transcript: ParsedTranscript;
  mode: WashMode;
  hints: Hints;
  repoState: RepoState;
  /**
   * Model-path self-consistency K (default DEFAULT_SAMPLES=3, capped MAX_SAMPLES=5);
   * absent or <=1 disables the ensemble (single call = old behavior). Heuristic ignores.
   */
  samples?: number;
}

export interface ClassifiedItem {
  text: string;
  recordIndex: number;
  evidence?: string;
}

export interface BoundaryCandidate {
  idealIndex: number;
  confidence: Confidence;
  summary: string;
  evidence: string[];
  tradeoff?: string;
  /** 0–1 normalized strength of THIS candidate's signal (calibration; optional). */
  strength?: number;
  /** Count of DISTINCT corroborating signal types for this region (optional). */
  support?: number;
  /** Explicit form of `support`; evidence strings and sample votes are not signal classes. */
  distinctSignalClasses?: number;
  /** Number of stochastic model samples voting for this candidate region. */
  sampleVotes?: number;
}

export interface SamplingDiagnostics {
  requestedSamples: number;
  completedSamples: number;
  schemaValidSamples: number;
  onsetSamples: number;
  cleanSamples: number;
  invalidSamples: number;
  consensusFractionOfAllRequested: number;
  consensusFractionOfValid: number;
}

export interface AnalyzerProposal {
  verifiedFacts: ClassifiedItem[];
  userInstructions: ClassifiedItem[];
  agentSpeculation: ClassifiedItem[];
  failedHypotheses: ClassifiedItem[];
  refutedHypotheses: ClassifiedItem[];
  toolObservations: ClassifiedItem[];
  testResults: {
    command: string;
    result: "pass" | "fail" | "unknown";
    recordIndex: number;
  }[];
  codeEdits: ClassifiedItem[];
  revertedEdits: ClassifiedItem[];
  openQuestions: string[];
  negativeConstraints: string[];
  boundaryCandidates: BoundaryCandidate[];
  resolutionEvidence: {
    resolved: boolean;
    evidence: string[];
    /** Transcript records supporting the canonical direction. */
    recordIndices?: number[];
  };
  relevantFiles: string[];
  /** Self-consistency: agreementFraction of the consensus onset (0–1; additive, optional). */
  agreement?: number;
  /** Compatibility count: number of requested samples (prefer `sampling`). */
  sampleCount?: number;
  /** Full accounting; invalid and clean samples never disappear from confidence. */
  sampling?: SamplingDiagnostics;
}

export interface AnalyzerBackend {
  readonly name: "heuristic" | "claude-cli" | "mock";
  analyze(input: AnalyzerInput): Promise<AnalyzerProposal>;
}

export interface BackendSelectionDeps {
  logger: Logger;
  pathHasClaude: () => boolean;
  forceHeuristics: boolean;
  /**
   * Injectable factory for the model backend. Kept injectable so tests never
   * reference the real `claude` process.
   */
  makeModelBackend?: () => AnalyzerBackend;
}
