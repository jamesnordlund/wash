import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { systemClock, systemUuidGen, stderrLogger, WashAbort, UsageError } from "../core/index.js";
import {
  parseArgs,
  printHelp,
  MAX_SAMPLES,
  VERSION,
  wantsHelp,
  wantsVersion,
} from "./args.js";
import { normalizeSessionId } from "../session-discovery/index.js";
import { runPipeline, type RunDeps } from "./pipeline.js";

export type { WashOptions } from "../core/index.js";
export { parseArgs } from "./args.js";
export type { RunDeps } from "./pipeline.js";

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

function confirmReview(): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.question("Write the whitewashed session? [y/N] ", (answer) => {
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    });
  });
}

function toStdout(line: string): void {
  process.stdout.write(`${line}\n`);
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
        ? partial.activeSessionId ?? null
        : normalizeSessionId(process.env.CLAUDE_CODE_SESSION_ID),
    pathHasClaude: partial?.pathHasClaude ?? pathHasClaude,
    confirmReview: partial?.confirmReview ?? confirmReview,
  };
}

/**
 * CLI entry point. Parses flags, handles `--help`/`--version`, surfaces deferred
 * flag notices, then runs the pipeline. Returns the process exit code
 * (0 ok/dry-run/help, 2 validation-failed, 3 abort, 4 usage error). Injectable
 * `deps` keep tests hermetic (fixed Clock/UuidGen, MockBackend, fake confirm).
 */
export async function run(
  argv: string[],
  deps?: Partial<RunDeps>,
): Promise<number> {
  const runDeps = fillDeps(deps);

  if (wantsHelp(argv)) {
    printHelp(toStdout);
    return 0;
  }
  if (wantsVersion(argv)) {
    toStdout(VERSION);
    return 0;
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

  for (const flag of options.deferredFlags) {
    runDeps.logger.warn(`cli: ${flag} is not yet implemented; ignoring (no-op)`);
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
