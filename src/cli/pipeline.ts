import { isAbsolute, join } from "node:path";
import {
  WashAbort,
  type Clock,
  type Logger,
  type UuidGen,
  type WashOptions,
} from "../core/index.js";
import {
  discoverSource,
  disposeSource,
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
  selectReviewedBoundary,
  CLEAN_REMOVAL_FLOOR,
  CORROBORATION_MEDIUM,
} from "../boundary-detector/index.js";
import { reconcile } from "../disk-reconciliation/index.js";
import { applyTailReview, generateTail, type TailClaimEdit } from "../replacement-tail/index.js";
import {
  recognizeClaudeSession,
  JsonlCloneWriter,
  type CloneResult,
  type CloneWriter,
} from "../clone-writer/index.js";
import {
  buildManifest,
  discardManifest,
  publishManifest,
  stageManifest,
} from "../manifest/index.js";
import {
  validateClone,
  writeErrorReport,
  hashFile,
  checkOriginalUnmodified,
  resumeSmokeTest,
  type ValidationReport,
} from "../validation/index.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReplacementTail } from "../replacement-tail/index.js";
import { modifiedRegionSchemaCheck } from "./schema-check.js";
import { ensureGitignore } from "./gitignore.js";
import { buildWashPlan } from "../wash-plan/index.js";
import { resolveProjectRoot } from "../project-root/index.js";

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
  reviewWash?: (
    decision: BoundaryDecision,
    tail: ReplacementTail,
    completeReview: (selection: ReviewSelection) => void,
  ) => Promise<boolean>;
  runResumeSmokeTest?: (
    sessionId: string,
    cwd: string,
    expectedPriorUserMessage: string,
  ) => Promise<boolean>;
  cloneWriter?: CloneWriter;
}

export interface ReviewSelection {
  boundaryId?: string;
  claimEdits?: TailClaimEdit[];
}

const EXIT_OK = 0;
const EXIT_VALIDATION_FAILED = 2;
const EXIT_ABORT = 3;

// PRE-gate floor: a heuristic candidate counts as a real contamination signal only
// when it clears both the minimal support and the low-weight signal strength.
const CLEAN_STRENGTH_FLOOR = 0.3;

const OVERRIDE_HINT =
  "To wash anyway, pass --force, an explicit --turn N, or an explicit cut hint (--since/--before/--after/--avoid).";

function hasContaminationAssertingHint(hints: WashOptions["hints"]): boolean {
  return Boolean(hints.since || hints.before || hints.after || hints.avoid);
}

/**
 * The user has asserted contamination exists: --force, an
 * explicit --turn, or an onset/cut hint. Free context and --keep constrain an
 * already-detected wash but do not themselves assert contamination. When true,
 * BOTH clean-session gates are
 * skipped so the normal wash proceeds. Keeps the escape hatch trivial to reason
 * about: a clean verdict is only reached on a fully-automatic run.
 */
function bypassCleanGates(options: WashOptions): boolean {
  return options.force || options.turn !== null || hasContaminationAssertingHint(options.hints);
}

function resolveOutputDir(cwd: string, outputDir: string): string {
  return isAbsolute(outputDir) ? outputDir : join(cwd, outputDir);
}

async function writeFailureReport(
  report: ValidationReport,
  outDir: string,
  deps: Pick<RunDeps, "clock" | "cwd" | "logger">,
): Promise<string> {
  try {
    return await writeErrorReport(report, outDir, { clock: deps.clock });
  } catch (error) {
    const fallback = join(deps.cwd, ".claude", "washes");
    if (fallback === outDir) throw error;
    deps.logger.error(`cli: could not write error report to ${outDir}; using ${fallback}`);
    return writeErrorReport(report, fallback, { clock: deps.clock });
  }
}

function dryRunReport(decision: BoundaryDecision, tail: ReplacementTail, logger: Logger): void {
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

function reviewReport(decision: BoundaryDecision, tail: ReplacementTail, logger: Logger): void {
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
  if (tail.claims.length > 0) {
    logger.info("evidence-linked claims (edit or remove during review):");
    for (const claim of tail.claims) {
      const sources = claim.evidence.map((evidence) => evidence.recordIndex).join(",");
      logger.info(`  [${claim.id}] ${claim.text} (records: ${sources || "user-owned"})`);
    }
  }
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

  // Resolve an invocation-owned root before auto-discovery so running /wash from
  // a repository subdirectory still selects the root project's Claude session.
  // The source transcript can refine this root after it has been parsed.
  const discoveryProject = await resolveProjectRoot({
    explicitRoot: options.projectRoot,
    invocationCwd: deps.cwd,
    sourcePath: null,
    transcript: null,
    homeDir: deps.homeDir,
    logger,
  });

  const discoveryDeps: DiscoveryDeps = {
    clock: deps.clock,
    logger,
    homeDir: deps.homeDir,
    cwd: discoveryProject.root,
    sessionRoots: discoveryProject.sessionRoots,
    interactive: deps.interactive,
    activeSessionId: deps.activeSessionId ?? null,
  };
  const source: SessionSource = await discoverSource({
    input: options.input,
    deps: discoveryDeps,
  });

  try {
    const snapshotText = await readFile(source.snapshotPath, "utf8");
    const transcript = parseJsonl(snapshotText, { logger });

    const project = await resolveProjectRoot({
      explicitRoot: options.projectRoot,
      invocationCwd: deps.cwd,
      sourcePath: source.originalPath,
      transcript,
      homeDir: deps.homeDir,
      logger,
    });
    if (options.input === "auto") {
      const sourceProject =
        options.projectRoot === null
          ? project
          : await resolveProjectRoot({
              explicitRoot: null,
              invocationCwd: discoveryProject.root,
              sourcePath: source.originalPath,
              transcript,
              homeDir: deps.homeDir,
              logger,
            });
      if (sourceProject.source !== "transcript" || sourceProject.root !== discoveryProject.root) {
        throw new WashAbort(
          "no-clone-possible",
          "the auto-discovered session does not belong to the invocation project",
        );
      }
    }

    // Hash the original BEFORE the clone write so `original-unmodified` can prove the
    // live session was never touched.
    const originalHashBefore =
      source.originalPath !== null ? await hashFile(source.originalPath) : null;
    const artifactDeps = { clock: deps.clock, cwd: project.root, logger };

    const repoState = await collectRepoState(project.root, { logger });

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
          (c.support ?? 0) >= CORROBORATION_MEDIUM && (c.strength ?? 0) >= CLEAN_STRENGTH_FLOOR,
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
    if (!bypass && decision.consequence_fraction < CLEAN_REMOVAL_FLOOR) {
      // floor, not round: the gate fires strictly `< CLEAN_REMOVAL_FLOOR`, so a
      // rounded percent could print a value that contradicts the printed threshold.
      const pct = Math.floor(decision.consequence_fraction * 100);
      const dissent = decision.alternatives.filter((a) =>
        a.boundary_id.startsWith("disagreement-onset-"),
      ).length;
      const dissentNote =
        dissent > 0
          ? ` ${dissent} sample(s) disagreed and proposed an earlier onset; pass --force or --turn to wash anyway.`
          : "";
      logger.info(
        `cli: nothing to wash: session doesn't appear contaminated (the detected boundary would remove only ${pct}% of conversational impact). ${OVERRIDE_HINT}${dissentNote}`,
      );
      return EXIT_OK;
    }

    const reconciliation = reconcile(repoState, proposal.relevantFiles);

    const tail = generateTail(proposal, reconciliation, options.mode, {
      tokenCap: options.tokenCap,
      transcript,
      hints: options.hints,
    });

    // HIGH-RISK timing: schema drift check fires AFTER tail generation and BEFORE any
    // filesystem write. On an unknown type inside the modified region it throws and
    // nothing is written.
    modifiedRegionSchemaCheck(transcript, decision.remove_from.message_index);

    const recognition = recognizeClaudeSession(transcript);
    if (!recognition.recognized) {
      throw new WashAbort(
        "no-clone-possible",
        `Claude session adapter did not recognize this source: ${recognition.reasons.join("; ")}`,
      );
    }

    if (options.dryRun) {
      dryRunReport(decision, tail, logger);
      return EXIT_OK;
    }

    // Until a held-out calibration corpus supports safe automation, every wash is
    // reviewed. Confidence controls presentation and diagnostics, never publication.
    reviewReport(decision, tail, logger);
    let completed: { boundary: BoundaryDecision; replacement: ReplacementTail } | undefined;
    function completeReview({ boundaryId, claimEdits }: ReviewSelection): void {
      completed = undefined;
      const boundary = selectReviewedBoundary(decision, boundaryId ?? "default", transcript);
      if (boundary !== decision) {
        modifiedRegionSchemaCheck(transcript, boundary.remove_from.message_index);
      }
      const replacement = claimEdits?.length
        ? applyTailReview(tail, claimEdits, options.tokenCap)
        : tail;
      logger.info(
        `reviewed boundary [${boundary.selected_boundary_id}]: preserve_through=${boundary.preserve_through.message_index} remove_from=${boundary.remove_from.message_index}`,
      );
      logger.info(`reviewed replacement tail (${replacement.mode}):`);
      logger.info(replacement.syntheticUserMessage);
      completed = { boundary, replacement };
    }
    if (!deps.reviewWash) completeReview({});
    const approved = deps.reviewWash
      ? await deps.reviewWash(decision, tail, completeReview)
      : await deps.confirmReview();
    if (approved !== true) {
      logger.warn("cli: review declined; nothing written");
      return EXIT_ABORT;
    }
    if (!completed) {
      logger.error("cli: review approved without finalizing the boundary and replacement tail");
      return EXIT_ABORT;
    }

    const sourceSnapshotSha256 = await hashFile(source.snapshotPath);
    const plan = buildWashPlan({
      sourcePath: source.originalPath,
      sourceSessionId:
        transcript.records.find((record) => record.sessionId !== null)?.sessionId ?? null,
      sourceByteHash: sourceSnapshotSha256,
      ...completed,
      sampling: proposal.sampling ?? null,
    });

    const preserveThroughIndex = plan.boundary.preserve_through.message_index;
    const newSessionId = deps.uuid.next();
    const writer = deps.cloneWriter ?? JsonlCloneWriter;
    const writerDeps = { uuid: deps.uuid, clock: deps.clock, logger, cwd: project.root };
    const outDir = resolveOutputDir(project.root, options.outputDir);

    // Establish repository hygiene before creating any backup, manifest, error
    // report, or final clone. A failure here cannot leave a resumable artifact.
    try {
      await ensureGitignore(project.root, logger, outDir);
    } catch (error) {
      logger.error(
        `cli: cannot establish artifact ignore hygiene: ${error instanceof Error ? error.message : String(error)}`,
      );
      return EXIT_VALIDATION_FAILED;
    }

    const stagedClone = await writer.stage(
      {
        transcript,
        preserveThroughIndex,
        tail: plan.replacement,
        source,
        newSessionId,
      },
      writerDeps,
    );
    let stagedManifest: Awaited<ReturnType<typeof stageManifest>> | undefined;
    let canaryStaged: typeof stagedClone | undefined;
    let canaryResult: CloneResult | undefined;
    let cloneResult: CloneResult | undefined;

    const cleanupArtifacts = async (): Promise<void> => {
      const actions: Array<() => Promise<void>> = [];
      if (canaryResult) actions.push(() => writer.retract(canaryResult!, writerDeps));
      if (cloneResult) actions.push(() => writer.retract(cloneResult!, writerDeps));
      if (canaryStaged) actions.push(() => writer.discard(canaryStaged!, writerDeps));
      actions.push(() => writer.discard(stagedClone, writerDeps));
      if (stagedManifest) actions.push(() => discardManifest(stagedManifest!));
      for (const action of actions) {
        try {
          await action();
        } catch (cleanupError) {
          logger.error(
            `cli: artifact cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
          );
        }
      }
    };

    try {
      const cloneSha256 = await hashFile(stagedClone.candidatePath);
      const manifest = buildManifest({
        mode: options.mode,
        source: {
          kind: source.kind,
          originalPath: source.originalPath,
          sessionId: transcript.records.find((r) => r.sessionId !== null)?.sessionId ?? null,
        },
        clone: { clonePath: stagedClone.clonePath, newSessionId: stagedClone.newSessionId },
        decision: plan.boundary,
        tail: plan.replacement,
        proposal,
        repo: repoState,
        reconciliation,
        fingerprint: transcript.schemaFingerprint,
        integrity: { sourceSnapshotSha256, cloneSha256 },
      });
      stagedManifest = await stageManifest(manifest, outDir, {
        clock: deps.clock,
        logger,
      });

      // removedIndices: everything after the boundary through the end (incl. any
      // /wash invocation records that were excluded from the clone).
      const removedIndices: number[] = [];
      for (let i = preserveThroughIndex + 1; i < transcript.records.length; i++) {
        removedIndices.push(i);
      }

      const report = await validateClone({
        clonePath: stagedClone.candidatePath,
        originalPath: source.originalPath,
        originalHashBefore,
        sourceSnapshotPath: source.snapshotPath,
        preserveThroughIndex,
        removedIndices,
        tail: plan.replacement,
        manifestPath: stagedManifest.stagedJsonPath,
        expectedSessionId: stagedClone.newSessionId,
        expectedLeafUuid: stagedClone.expectedLeafUuid,
      });

      if (!report.ok) {
        await cleanupArtifacts();
        const errorPath = await writeFailureReport(report, outDir, artifactDeps);
        logger.error(`cli: validation failed; clone not exposed. See ${errorPath}`);
        for (const check of report.checks.filter((c) => !c.ok)) {
          logger.error(`  FAIL ${check.id}: ${check.detail}`);
        }
        return EXIT_VALIDATION_FAILED;
      }

      if (options.resumeSmokeTest) {
        const smoke =
          deps.runResumeSmokeTest ??
          ((sessionId: string, cwd: string, expectedPriorUserMessage: string) =>
            resumeSmokeTest(sessionId, expectedPriorUserMessage, { cwd }));
        // Claude can only load a UUID-named file from the real session directory.
        // Exercise a disposable clone with a distinct identity, retract it, and
        // keep the reviewed target filename absent until the canary has passed.
        const canarySessionId = deps.uuid.next();
        canaryStaged = await writer.stage(
          {
            transcript,
            preserveThroughIndex,
            tail: plan.replacement,
            source,
            newSessionId: canarySessionId,
          },
          writerDeps,
        );
        canaryResult = await writer.publish(canaryStaged, writerDeps);
        const passed = await smoke(
          canaryResult.newSessionId,
          project.root,
          plan.replacement.syntheticUserMessage,
        );
        await writer.retract(canaryResult, writerDeps);
        await writer.discard(canaryStaged, writerDeps);
        canaryResult = undefined;
        canaryStaged = undefined;
        if (!passed) {
          await cleanupArtifacts();
          const smokeReport = {
            ok: false,
            checks: [
              {
                id: "resume-smoke" as const,
                ok: false,
                detail: "Claude Code could not resume the published canary clone",
              },
            ],
          };
          const errorPath = await writeFailureReport(smokeReport, outDir, artifactDeps);
          logger.error(`cli: resume smoke test failed; clone retracted. See ${errorPath}`);
          return EXIT_VALIDATION_FAILED;
        }
      }

      // Minimize the validation-to-publication race: re-check the live source as
      // the final operation before the reviewed target filename is created. An
      // append-only extension is accepted only when the immutable snapshot is
      // still an exact byte prefix.
      const sourceRecheck = await checkOriginalUnmodified(
        source.originalPath,
        originalHashBefore,
        await readFile(source.snapshotPath),
      );
      if (!sourceRecheck.ok) {
        await cleanupArtifacts();
        const sourceReport: ValidationReport = {
          ok: false,
          checks: [
            {
              id: "original-unmodified",
              ok: false,
              detail: sourceRecheck.detail,
            },
          ],
        };
        const errorPath = await writeFailureReport(sourceReport, outDir, artifactDeps);
        logger.error(
          `cli: source changed before publication; candidate discarded. See ${errorPath}`,
        );
        return EXIT_VALIDATION_FAILED;
      }

      cloneResult = await writer.publish(stagedClone, writerDeps);
      await publishManifest(stagedManifest, { logger });
    } catch (error) {
      await cleanupArtifacts();
      const publicationReport = {
        ok: false,
        checks: [
          {
            id: "publication" as const,
            ok: false,
            detail: error instanceof Error ? error.message : String(error),
          },
        ],
      };
      const errorPath = await writeFailureReport(publicationReport, outDir, artifactDeps);
      logger.error(`cli: transactional publication failed; artifacts retracted. See ${errorPath}`);
      return EXIT_VALIDATION_FAILED;
    }

    logger.info(`cli: whitewashed session ${cloneResult.newSessionId} ready`);
    // The resume command is the sole clean stdout line.
    emit(`claude --resume ${cloneResult.newSessionId}`);
    return EXIT_OK;
  } finally {
    await disposeSource(source);
  }
}
