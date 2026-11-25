import type { AnalyzerProposal } from "./types.js";

/** Default K for the model path (stability vs. spend). */
export const DEFAULT_SAMPLES = 3;
/** Hard cap on K (cost/latency bound); larger values clamp to this. */
export const MAX_SAMPLES = 5;
/** Max in-flight `claude -p` processes (bounded parallelism). */
export const SAMPLE_CONCURRENCY = 3;
/** τ: onsets within this many records cluster together (consensus). */
export const ONSET_CLUSTER_RECORDS = 3;

/** A single-linkage cluster of sample onsets (sorted ascending). */
export interface OnsetCluster {
  onsets: number[];
  /** Lower-median representative onset (an actual sample onset). */
  representative: number;
}

/**
 * A sample's chosen onset is the earliest contamination onset it proposed: the
 * minimum `idealIndex` among its candidates (the same earliest-onset rule the
 * detector uses). Returns null when the sample proposed no candidates.
 */
export function sampleOnset(proposal: AnalyzerProposal): number | null {
  if (proposal.boundaryCandidates.length === 0) return null;
  return Math.min(...proposal.boundaryCandidates.map((c) => c.idealIndex));
}

/** Lower-median of a non-empty ascending array (stays an actual element). */
function lowerMedian(sorted: number[]): number {
  const value = sorted[Math.floor((sorted.length - 1) / 2)];
  if (value === undefined) throw new Error("lowerMedian requires a non-empty array");
  return value;
}

/**
 * Single-linkage clustering over sample onsets: sort ascending, then start a new
 * cluster whenever the gap to the prior onset exceeds τ (`ONSET_CLUSTER_RECORDS`).
 * Each cluster's representative is its lower-median onset.
 */
export function clusterOnsets(
  onsets: number[],
  tau = ONSET_CLUSTER_RECORDS,
  position: (onset: number) => number = (onset) => onset,
): OnsetCluster[] {
  if (onsets.length === 0) return [];
  const sorted = [...onsets].sort((a, b) => position(a) - position(b) || a - b);
  const clusters: number[][] = [[sorted[0]!]];
  for (let i = 1; i < sorted.length; i++) {
    const current = clusters[clusters.length - 1];
    const onset = sorted[i];
    if (!current || onset === undefined) continue;
    const previous = current[current.length - 1];
    if (previous === undefined) continue;
    if (position(onset) - position(previous) > tau) {
      clusters.push([onset]);
    } else {
      current.push(onset);
    }
  }
  return clusters.map((onsets) => ({
    onsets,
    representative: lowerMedian([...onsets].sort((a, b) => position(a) - position(b) || a - b)),
  }));
}

/**
 * The consensus is the largest cluster; ties in size break toward the cluster
 * with the EARLIER median (conservative — errs toward review rather than
 * silently keeping contamination). Clusters arrive sorted ascending by onset.
 */
export function consensusCluster(clusters: OnsetCluster[]): OnsetCluster | null {
  if (clusters.length === 0) return null;
  let best = clusters[0]!;
  for (const c of clusters.slice(1)) {
    if (
      c.onsets.length > best.onsets.length ||
      (c.onsets.length === best.onsets.length && c.representative < best.representative)
    ) {
      best = c;
    }
  }
  return best;
}

/**
 * Run `task` for each item with at most `limit` in flight (a hand-rolled promise
 * pool; no runtime dependency). Results are returned in input order.
 */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await task(items[i]!, i);
    }
  };
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () =>
    worker(),
  );
  await Promise.all(workers);
  return results;
}
