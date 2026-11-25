export interface Clock {
  now(): Date;
}

export interface UuidGen {
  next(): string;
}

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export type WashMode = "open" | "closed" | "auto";
export type Confidence = "high" | "medium" | "low";
export type Strategy = "auto" | "hinted" | "explicit";

export interface Hints {
  free?: string;
  since?: string;
  before?: string;
  after?: string;
  keep?: string;
  avoid?: string;
}

export interface WashOptions {
  mode: WashMode;
  turn: number | null;
  strategy: "conservative" | "aggressive" | "default";
  hints: Hints;
  input: "auto" | string;
  projectRoot: string | null;
  outputDir: string;
  dryRun: boolean;
  review: boolean;
  forceHeuristics: boolean;
  tokenCap: number;
  resumeSmokeTest: boolean;
  /** Model-path self-consistency K; parsed/clamped by cli (default 3, cap 5). Heuristic ignores. */
  samples: number;
  /** The raw pre-clamp `--samples`/`--consistency` value (defaults to `samples`); lets the cli surface the clamp notice without re-walking argv. */
  samplesRequested: number;
  /** --force: assert contamination exists; bypass BOTH clean-session gates (default false). */
  force: boolean;
}
