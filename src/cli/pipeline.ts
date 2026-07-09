import { isAbsolute, join } from "node:path";
import type { Clock, Logger, UuidGen, WashOptions } from "../core/index.js";
import {
  discoverSource,
  type DiscoveryDeps,
  type SessionSource,
} from "../session-discovery/index.js";
import { parseJsonl } from "../jsonl-parser/index.js";
import { readFile } from "node:fs/promises";
import { collectRepoState } from "../repo-state/index.js";
import {
  selectBackend,
  HeuristicBackend,
  type AnalyzerBackend,
  type AnalyzerProposal,
} from "../analyzer/index.js";
import {
  detectBoundary,
  CLEAN_REMOVAL_FLOOR,
  CORROBORATION_MEDIUM,
} from "../boundary-detector/index.js";
import { reconcile } from "../disk-reconciliation/index.js";
import { generateTail } from "../replacement-tail/index.js";
import { selectCloneWriter } from "../clone-writer/index.js";
import { buildManifest, writeManifest } from "../manifest/index.js";
import {
  validateClone,
  writeErrorReport,
  hashFile,
} from "../validation/index.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";
import { modifiedRegionSchemaCheck } from "./schema-check.js";
import { ensureGitignore } from "./gitignore.js";

export interface RunDeps {
  clock: Clock;
  uuid: UuidGen;
  logger: Logger;
  backend?: AnalyzerBackend;
  homeDir: string;
  cwd: string;
  interactive: boolean;
  /** Bare UUID of the enclosing Claude Code session, or null outside one. */
  activeSessionId?: string | null;
  pathHasClaude: () => boolean;
  confirmReview: () => Promise<boolean>;
}

const EXIT_OK = 0;
const EXIT_VALIDATION_FAILED = 2;
const EXIT_ABORT = 3;

// PRE-gate floor: a heuristic candidate counts as a real contamination signal only
// when it clears both the minimal support and the low-weight signal strength.
const CLEAN_STRENGTH_FLOOR = 0.3;

const OVERRIDE_HINT =
  "To wash anyway, pass --force, an explicit --turn N, or a hint (e.g. --hint \"…\").";

function hasHint(hints: WashOptions["hints"]): boolean {
  return Boolean(
    hints.free || hints.since || hints.before || hints.after || hints.keep || hints.avoid,
  );
}

/**
 * The user has asserted contamination exists: --force, an
 * explicit --turn, or any semantic hint. When true, BOTH clean-session gates are
 * skipped so the normal wash proceeds. Keeps the escape hatch trivial to reason
 * about: a clean verdict is only reached on a fully-automatic run.
 */
function bypassCleanGates(options: WashOptions): boolean {
  return options.force || options.turn !== null || hasHint(options.hints);
}

function resolveOutputDir(cwd: string, outputDir: string): string {
  return isAbsolute(outputDir) ? outputDir : join(cwd, outputDir);
}

function dryRunReport(
  decision: BoundaryDecision,
  tail: ReplacementTail,
  logger: Logger,
): void {
  logger.info("--- dry run: nothing will be written ---");
  logger.info(
    `boundary: preserve_through=${decision.preserve_through.message_index} remove_from=${decision.remove_from.message_index} confidence=${decision.confidence}`,
  );
  for (const alt of decision.alternatives) {
    logger.info(`alternative [${alt.boundary_id}]: ${alt.description} (${alt.tradeoff})`);
  }
  logger.info(`proposed tail (${tail.mode}):`);
  logger.info(tail.syntheticUserMessage);
}

function reviewReport(
  decision: BoundaryDecision,
  tail: ReplacementTail,
  logger: Logger,
): void {
  logger.info("--- review: confirm before writing ---");
  logger.info(
    `selected boundary: preserve_through=${decision.preserve_through.message_index} remove_from=${decision.remove_from.message_index} confidence=${decision.confidence}`,
  );
  logger.info(`${decision.alternatives.length} alternative boundary(ies):`);
  for (const alt of decision.alternatives) {
    logger.info(`  [${alt.boundary_id}] ${alt.description} — ${alt.tradeoff}`);
  }
  if (decision.confidence_reasons.length > 0) {
    logger.info("confidence reasons:");
    for (const reason of decision.confidence_reasons) {
      logger.info(`  - ${reason}`);
    }
  }
  if (decision.compaction_flag) {
    logger.info(`compaction: ${decision.compaction_flag.note}`);
  }
  logger.info(`proposed replacement tail (${tail.mode}):`);
  logger.info(tail.syntheticUserMessage);
}

/**
 * Composition root for the pipeline. Discovers + snapshots the
 * source, parses, collects repo state, analyzes, detects the boundary, reconciles
 * disk, generates the tail, runs the modified-region schema check (after tail
 * generation, before ANY write), branches on dry-run/review, writes the clone and
 * manifest, validates, and prints the resume command on stdout (all logs go to
 * stderr). Returns the process exit code; throws `WashAbort` on hard aborts.
 */
export async function runPipeline(
  options: WashOptions,
  deps: RunDeps,
  emit: (line: string) => void,
): Promise<number> {
  const { logger } = deps;

  const discoveryDeps: DiscoveryDeps = {
    clock: deps.clock,
    logger,
    homeDir: deps.homeDir,
    cwd: deps.cwd,
    interactive: deps.interactive,
    activeSessionId: deps.activeSessionId ?? null,
  };
  const source: SessionSource = await discoverSource({
    input: options.input,
    deps: discoveryDeps,
  });

  const snapshotText = await readFile(source.snapshotPath, "utf8");
  const transcript = parseJsonl(snapshotText, { logger });

  // Hash the original BEFORE the clone write so `original-unmodified` can prove the
  // live session was never touched.
  const originalHashBefore =
    source.originalPath !== null ? await hashFile(source.originalPath) : null;

  const repoState = await collectRepoState(deps.cwd, { logger });

  const bypass = bypassCleanGates(options);

  // Clean-session PRE-gate (deterministic, cheap). Run the heuristic backend once
  // BEFORE the model ensemble: if no
  // candidate clears the support/strength floor, there is no contamination signal —
  // no-op and short-circuit BEFORE any model call (the K samples are skipped).
  let heuristicProposal: AnalyzerProposal | null = null;
  if (!bypass) {
    heuristicProposal = await new HeuristicBackend().analyze({
      transcript,
      mode: options.mode,
      hints: options.hints,
      repoState,
      samples: options.samples,
    });
    const surviving = heuristicProposal.boundaryCandidates.filter(
      (c) =>
        (c.support ?? 0) >= CORROBORATION_MEDIUM &&
        (c.strength ?? 0) >= CLEAN_STRENGTH_FLOOR,
    );
    if (surviving.length === 0) {
      logger.info(
        `cli: nothing to wash: no contamination signal detected in this session. ${OVERRIDE_HINT}`,
      );
      return EXIT_OK;
    }
  }

  const backend =
    deps.backend ??
    selectBackend({
      logger,
      pathHasClaude: deps.pathHasClaude,
      forceHeuristics: options.forceHeuristics,
    });

  // Reuse the PRE-gate heuristic proposal when the selected backend IS the
  // heuristic backend (no double work); otherwise run the selected backend
  // (which may be the model ensemble on the model path).
  const proposal: AnalyzerProposal =
    heuristicProposal !== null && backend.name === "heuristic"
      ? heuristicProposal
      : await backend.analyze({
          transcript,
          mode: options.mode,
          hints: options.hints,
          repoState,
          samples: options.samples,
        });

  const decision = detectBoundary(proposal, transcript, options, { logger });

  // Clean-session POST-gate (deterministic). The detected cut removes only a
  // trivial trailing slice — the
  // analyzer effectively said "clean". Short-circuit BEFORE disk-reconciliation and
  // tail generation, so closed mode can never fabricate a "successful route" tail
  // for a clean session. Writes nothing; exit 0.
  if (!bypass && decision.removal_fraction < CLEAN_REMOVAL_FLOOR) {
    // floor, not round: the gate fires strictly `< CLEAN_REMOVAL_FLOOR`, so a
    // rounded percent could print a value that contradicts the printed threshold.
    const pct = Math.floor(decision.removal_fraction * 100);
    const dissent = decision.alternatives.filter((a) =>
      a.boundary_id.startsWith("disagreement-onset-"),
    ).length;
    const dissentNote =
      dissent > 0
        ? ` ${dissent} sample(s) disagreed and proposed an earlier onset; pass --force or --turn to wash anyway.`
        : "";
    logger.info(
      `cli: nothing to wash: session doesn't appear contaminated (the detected boundary would remove only ${pct}% of records). ${OVERRIDE_HINT}${dissentNote}`,
    );
    return EXIT_OK;
  }

  const reconciliation = reconcile(repoState, proposal.relevantFiles);

  const tail = generateTail(
    decision,
    proposal,
    reconciliation,
    options.mode,
    { logger, tokenCap: options.tokenCap },
  );

  // HIGH-RISK timing: schema drift check fires AFTER tail generation and BEFORE any
  // filesystem write. On an unknown type inside the modified region it throws and
  // nothing is written.
  modifiedRegionSchemaCheck(transcript, decision.remove_from.message_index);

  if (options.dryRun) {
    dryRunReport(decision, tail, logger);
    return EXIT_OK;
  }

  const reviewNeeded =
    options.review ||
    decision.confidence === "low" ||
    decision.force_review;
  if (reviewNeeded) {
    reviewReport(decision, tail, logger);
    const confirmed = await deps.confirmReview();
    if (!confirmed) {
      logger.warn("cli: review declined; nothing written");
      return EXIT_ABORT;
    }
  }

  const preserveThroughIndex = decision.preserve_through.message_index;
  const newSessionId = deps.uuid.next();
  const writer = selectCloneWriter(options);
  const cloneResult = await writer.write(
    { transcript, preserveThroughIndex, tail, source, newSessionId },
    { uuid: deps.uuid, clock: deps.clock, logger, cwd: deps.cwd },
  );

  const outDir = resolveOutputDir(deps.cwd, options.outputDir);
  const manifest = buildManifest({
    mode: options.mode,
    source: {
      kind: source.kind,
      originalPath: source.originalPath,
      sessionId: transcript.records.find((r) => r.sessionId !== null)?.sessionId ?? null,
    },
    clone: { clonePath: cloneResult.clonePath, newSessionId: cloneResult.newSessionId },
    decision,
    tail,
    proposal,
    repo: repoState,
    reconciliation,
    fingerprint: transcript.schemaFingerprint,
  });
  const manifestPaths = await writeManifest(manifest, outDir, {
    clock: deps.clock,
    logger,
  });

  // removedIndices: everything after the boundary through the end (incl. any /wash
  // invocation records that were excluded from the clone).
  const removedIndices: number[] = [];
  for (let i = preserveThroughIndex + 1; i < transcript.records.length; i++) {
    removedIndices.push(i);
  }

  const report = await validateClone({
    clonePath: cloneResult.clonePath,
    originalPath: source.originalPath,
    originalHashBefore,
    preserveThroughIndex,
    removedIndices,
    tail,
    manifestPath: manifestPaths.jsonPath,
  });

  if (!report.ok) {
    const errorPath = await writeErrorReport(report, outDir, { clock: deps.clock });
    logger.error(
      `cli: validation failed; clone not exposed. See ${errorPath}`,
    );
    for (const check of report.checks.filter((c) => !c.ok)) {
      logger.error(`  FAIL ${check.id}: ${check.detail}`);
    }
    return EXIT_VALIDATION_FAILED;
  }

  await ensureGitignore(deps.cwd, logger);

  logger.info(`cli: whitewashed session ${cloneResult.newSessionId} ready`);
  // The resume command is the sole clean stdout line.
  emit(`claude --resume ${cloneResult.newSessionId}`);
  return EXIT_OK;
}
