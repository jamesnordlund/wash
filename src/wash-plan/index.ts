import type { SamplingDiagnostics } from "../analyzer/types.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";
import { CLAUDE_SESSION_ADAPTER } from "../clone-writer/index.js";

/** Stable, deterministic handoff between analysis/review and vendor byte construction. */
export interface WashPlan {
  source: {
    path: string | null;
    sessionId: string | null;
    byteHash: string;
    adapter: string;
    adapterCompatibilityPolicy: string;
  };
  boundary: BoundaryDecision;
  replacement: ReplacementTail;
  confidence: {
    decision: "review-required";
    label: BoundaryDecision["confidence"];
    diagnostics: string[];
    sampling: SamplingDiagnostics | null;
  };
}

export function buildWashPlan(input: {
  sourcePath: string | null;
  sourceSessionId: string | null;
  sourceByteHash: string;
  boundary: BoundaryDecision;
  replacement: ReplacementTail;
  sampling: SamplingDiagnostics | null;
}): WashPlan {
  return {
    source: {
      path: input.sourcePath,
      sessionId: input.sourceSessionId,
      byteHash: input.sourceByteHash,
      adapter: CLAUDE_SESSION_ADAPTER.name,
      adapterCompatibilityPolicy: CLAUDE_SESSION_ADAPTER.compatibilityPolicy,
    },
    boundary: input.boundary,
    replacement: input.replacement,
    confidence: {
      decision: "review-required",
      label: input.boundary.confidence,
      diagnostics: [...input.boundary.confidence_reasons],
      sampling: input.sampling,
    },
  };
}
