import type { Confidence, Strategy, Logger } from "../core/index.js";

export interface Endpoint {
  message_index: number;
  summary: string;
}

export interface AlternativeBoundary {
  boundary_id: string;
  description: string;
  tradeoff: string;
}

export interface BoundaryDecision {
  strategy: Strategy;
  selected_boundary_id: string;
  confidence: Confidence;
  force_review: boolean;
  confidence_reasons: string[];
  preserve_through: Endpoint;
  remove_from: Endpoint;
  evidence: string[];
  risks: string[];
  alternatives: AlternativeBoundary[];
  snap_adjustment: { from_index: number; to_index: number; reason: string } | null;
  compaction_flag: { record_index: number; note: string } | null;
  /**
   * ADDITIVE: removed/total ratio from the calibration layer, threaded to the cli
   * POST clean-session gate. Deterministic.
   */
  removal_fraction: number;
}

export interface DetectDeps {
  logger: Logger;
}
