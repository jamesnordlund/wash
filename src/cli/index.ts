import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { systemClock, systemUuidGen, stderrLogger, WashAbort, UsageError } from "../core/index.js";
import { parseArgs, printHelp, MAX_SAMPLES, VERSION, wantsHelp, wantsVersion } from "./args.js";
import { runPipeline, type RunDeps } from "./pipeline.js";
import type { TailClaimEdit } from "../replacement-tail/index.js";
import { normalizeSessionId, resolveProjectSessionDir } from "../session-discovery/index.js";
import { parseJsonl } from "../jsonl-parser/index.js";
import {
  CLAUDE_SESSION_ADAPTER,
  isTestedClaudeVersion,
  recognizeClaudeSession,
} from "../clone-writer/index.js";
import { resolveProjectRoot } from "../project-root/index.js";

export type { WashOptions } from "../core/index.js";
export { parseArgs } from "./args.js";
export type { ReviewSelection, RunDeps } from "./pipeline.js";

const EXIT_ABORT = 3;
const EXIT_USAGE = 4;

function pathHasClaude(): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function createReviewInput() {
  const input = process.stdin;
  const rl = createInterface({ input, output: process.stderr });
  let closed = input.readableEnded || input.destroyed;
  rl.once("close", () => {
    closed = true;
  });

  return {
    ask(prompt: string): Promise<string | undefined> {
      if (closed) return Promise.resolve(undefined);
      return new Promise((resolve) => {
        const onClose = () => resolve(undefined);
        rl.once("close", onClose);
        rl.question(prompt, (answer) => {
          rl.removeListener("close", onClose);
          resolve(answer.trim());
        });
      });
    },
    close: () => rl.close(),
  };
}

async function confirmReview(): Promise<boolean> {
  const review = createReviewInput();
  try {
    const answer = await review.ask("Write the whitewashed session? [y/N] ");
    return answer !== undefined && /^y(es)?$/i.test(answer);
  } finally {
    review.close();
  }
}

const interactiveReview: NonNullable<RunDeps["reviewWash"]> = async (decision, tail, complete) => {
  const review = createReviewInput();
  try {
    const boundaryIds = new Set([
      "default",
      ...decision.alternatives.map((alternative) => alternative.boundary_id),
    ]);
    let boundaryId = "default";
    for (;;) {
      const answer = await review.ask(`Boundary [${[...boundaryIds].join("/")}] (default): `);
      if (answer === undefined) return false;
      const selected = answer || "default";
      if (boundaryIds.has(selected)) {
        boundaryId = selected;
        break;
      }
      process.stderr.write(`Unknown boundary "${selected}".\n`);
    }

    const claimEdits: TailClaimEdit[] = [];
    for (const claim of tail.claims) {
      for (;;) {
        const answer = await review.ask(`Claim ${claim.id} [keep/drop/edit] (keep): `);
        if (answer === undefined) return false;
        const action = answer.toLowerCase();
        if (action === "" || action === "keep" || action === "k") break;
        if (action === "drop" || action === "d") {
          claimEdits.push({ claimId: claim.id, text: null });
          break;
        }
        if (action === "edit" || action === "e") {
          const replacement = await review.ask("Replacement constraint: ");
          if (replacement === undefined) return false;
          if (replacement.length === 0) {
            process.stderr.write("Replacement cannot be empty; choose drop instead.\n");
            continue;
          }
          claimEdits.push({ claimId: claim.id, text: replacement });
          break;
        }
        process.stderr.write("Choose keep, drop, or edit.\n");
      }
    }

    complete({ boundaryId, claimEdits });
    const answer = await review.ask("Publish this reviewed wash? [y/N] ");
    return answer !== undefined && /^y(es)?$/i.test(answer);
  } finally {
    review.close();
  }
};

function toStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function runDoctor(deps: RunDeps): Promise<number> {
  toStdout(`wash-session ${VERSION}`);
  if (!deps.pathHasClaude()) {
    toStdout("claude: not found on PATH");
  } else {
    try {
      const version = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();
      toStdout(`claude: ${version}`);
    } catch {
      toStdout("claude: found, but version probe failed");
    }
  }

  const invocationProject = await resolveProjectRoot({
    explicitRoot: null,
    invocationCwd: deps.cwd,
    sourcePath: null,
    transcript: null,
    homeDir: deps.homeDir,
    logger: deps.logger,
  });
  let manifestRoot = invocationProject.root;
  toStdout(`project root: ${invocationProject.root} (${invocationProject.source})`);
  const sessionDir = resolveProjectSessionDir(invocationProject.root, deps.homeDir);
  let jsonl: string[] = [];
  try {
    jsonl = (await readdir(sessionDir)).filter((entry) => entry.endsWith(".jsonl"));
    toStdout(`session directory: ${sessionDir} (${jsonl.length} JSONL file(s))`);
  } catch {
    toStdout(`session directory: unavailable (${sessionDir})`);
  }
  if (jsonl.length > 0) {
    const newest = (
      await Promise.all(
        jsonl.map(async (entry) => ({
          entry,
          mtime: (await stat(join(sessionDir, entry))).mtimeMs,
        })),
      )
    ).sort((a, b) => b.mtime - a.mtime)[0]!;
    try {
      const transcript = parseJsonl(await readFile(join(sessionDir, newest.entry), "utf8"), {
        logger: deps.logger,
      });
      const recognition = recognizeClaudeSession(transcript);
      const project = await resolveProjectRoot({
        explicitRoot: null,
        invocationCwd: deps.cwd,
        sourcePath: join(sessionDir, newest.entry),
        transcript,
        homeDir: deps.homeDir,
        logger: deps.logger,
      });
      manifestRoot = project.root;
      if (project.root !== invocationProject.root || project.source === "transcript") {
        toStdout(`session project root: ${project.root} (${project.source})`);
      }
      toStdout(
        recognition.recognized
          ? `session adapter: structurally compatible (${CLAUDE_SESSION_ADAPTER.name}, Claude Code ${recognition.detectedVersion}; ${isTestedClaudeVersion(recognition.detectedVersion) ? "canary-tested" : "untested version"})`
          : `session adapter: incompatible (${recognition.reasons.join("; ")})`,
      );
    } catch (error) {
      toStdout(
        `session adapter: probe failed (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }
  toStdout(`manifest directory: ${join(manifestRoot, ".claude", "washes")}`);
  return 0;
}

function fillDeps(partial: Partial<RunDeps> | undefined): RunDeps {
  return {
    clock: partial?.clock ?? systemClock,
    uuid: partial?.uuid ?? systemUuidGen,
    logger: partial?.logger ?? stderrLogger,
    backend: partial?.backend,
    homeDir: partial?.homeDir ?? homedir(),
    cwd: partial?.cwd ?? process.cwd(),
    interactive: partial?.interactive ?? Boolean(process.stdin.isTTY),
    // `in` check (not ??) so tests can pass an explicit null to mean "not inside
    // a Claude Code session" without the real env var leaking through.
    activeSessionId:
      partial && "activeSessionId" in partial
        ? (partial.activeSessionId ?? null)
        : normalizeSessionId(process.env.CLAUDE_CODE_SESSION_ID),
    pathHasClaude: partial?.pathHasClaude ?? pathHasClaude,
    confirmReview: partial?.confirmReview ?? confirmReview,
    reviewWash: partial?.reviewWash ?? (partial?.confirmReview ? undefined : interactiveReview),
    runResumeSmokeTest: partial?.runResumeSmokeTest,
    cloneWriter: partial?.cloneWriter,
  };
}

/**
 * CLI entry point. Parses flags, handles `--help`/`--version`, then runs the
 * pipeline. Returns the process exit code
 * (0 ok/dry-run/help, 2 validation-failed, 3 abort, 4 usage error). Injectable
 * `deps` keep tests hermetic (fixed Clock/UuidGen, MockBackend, fake confirm).
 */
export async function run(argv: string[], deps?: Partial<RunDeps>): Promise<number> {
  const runDeps = fillDeps(deps);

  if (wantsHelp(argv)) {
    printHelp(toStdout);
    return 0;
  }
  if (wantsVersion(argv)) {
    toStdout(VERSION);
    return 0;
  }
  if (argv[0] === "doctor") {
    if (argv.length > 1) {
      runDeps.logger.error(`usage error: doctor takes no flags`);
      return EXIT_USAGE;
    }
    return runDoctor(runDeps);
  }

  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      runDeps.logger.error(`usage error: ${err.message}`);
      return EXIT_USAGE;
    }
    throw err;
  }

  // A --samples/--consistency value above the cap is clamped in parseArgs, which
  // surfaces the pre-clamp value on options.samplesRequested; print the notice
  // here (via the logger/stderr, like the other CLI notices).
  if (options.samplesRequested > MAX_SAMPLES) {
    runDeps.logger.warn(
      `cli: --samples ${options.samplesRequested} exceeds the cap; clamping to ${MAX_SAMPLES}`,
    );
  }

  try {
    return await runPipeline(options, runDeps, toStdout);
  } catch (err) {
    if (err instanceof UsageError) {
      runDeps.logger.error(`usage error: ${err.message}`);
      return EXIT_USAGE;
    }
    if (err instanceof WashAbort) {
      runDeps.logger.error(`abort (${err.code}): ${err.message}`);
      return EXIT_ABORT;
    }
    throw err;
  }
}
