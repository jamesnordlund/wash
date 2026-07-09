import type {
  AnalyzerBackend,
  AnalyzerInput,
  AnalyzerProposal,
} from "./types.js";

const EMPTY_PROPOSAL: AnalyzerProposal = {
  verifiedFacts: [],
  userInstructions: [],
  agentSpeculation: [],
  failedHypotheses: [],
  refutedHypotheses: [],
  toolObservations: [],
  testResults: [],
  codeEdits: [],
  revertedEdits: [],
  openQuestions: [],
  negativeConstraints: [],
  boundaryCandidates: [],
  resolutionEvidence: { resolved: false, evidence: [] },
  relevantFiles: [],
};

/**
 * Deterministic backend for tests. Returns a fixed proposal (optionally
 * overridden) so boundary/tail behaviour is reproducible without a model.
 */
export class MockBackend implements AnalyzerBackend {
  readonly name = "mock" as const;

  constructor(private readonly fixed: Partial<AnalyzerProposal> = {}) {}

  analyze(_input: AnalyzerInput): Promise<AnalyzerProposal> {
    return Promise.resolve({ ...EMPTY_PROPOSAL, ...this.fixed });
  }
}
