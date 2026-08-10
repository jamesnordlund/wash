import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
import {
  runPipeline,
  type ReviewResponse,
  type RunDeps,
} from "./pipeline.js";
import type { BoundaryDecision } from "../boundary-detector/index.js";
import type { ReplacementTail, TailClaimEdit } from "../replacement-tail/index.js";
import { ensureGitignore } from "./gitignore.js";
import {
  normalizeSessionId,
  resolveProjectSessionDir,
} from "../session-discovery/index.js";
import { parseJsonl } from "../jsonl-parser/index.js";
import {
  CLAUDE_SESSION_ADAPTER,
  isTestedClaudeVersion,
  recognizeClaudeSession,
} from "../clone-writer/index.js";

export type { WashOptions } from "../core/index.js";
export { parseArgs } from "./args.js";
export type { ReviewResponse, RunDeps } from "./pipeline.js";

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

function ask(
  rl: ReturnType<typeof createInterface>,
  prompt: string,
): Promise<string> {
  return new Promise((resolve) => rl.question(prompt, (answer) => resolve(answer.trim())));
}

async function interactiveReview(
  decision: BoundaryDecision,
  tail: ReplacementTail,
): Promise<ReviewResponse> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const boundaryIds = new Set([
      "default",
      ...decision.alternatives.map((alternative) => alternative.boundary_id),
    ]);
    let boundaryId = "default";
    for (;;) {
      const answer = await ask(
        rl,
        `Boundary [${[...boundaryIds].join("/")}] (default): `,
      );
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
        const action = (await ask(
          rl,
          `Claim ${claim.id} [keep/drop/edit] (keep): `,
        )).toLowerCase();
        if (action === "" || action === "keep" || action === "k") break;
        if (action === "drop" || action === "d") {
          claimEdits.push({ claimId: claim.id, text: null });
          break;
        }
        if (action === "edit" || action === "e") {
          const replacement = await ask(rl, "Replacement constraint: ");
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

    const approved = /^y(es)?$/i.test(await ask(rl, "Publish this reviewed wash? [y/N] "));
    return { approved, boundaryId, claimEdits };
  } finally {
    rl.close();
  }
}

function toStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function installSlashCommand(deps: RunDeps, force: boolean): Promise<number> {
  const source = fileURLToPath(new URL("../../.claude/commands/wash.md", import.meta.url));
  const target = join(deps.cwd, ".claude", "commands", "wash.md");
  if (!force && await exists(target)) {
    deps.logger.error(`install: refusing to replace ${target}; pass --force to overwrite`);
    return EXIT_ABORT;
  }
  await ensureGitignore(deps.cwd, deps.logger);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  toStdout(target);
  return 0;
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

  const sessionDir = resolveProjectSessionDir(deps.cwd, deps.homeDir);
  let jsonl: string[] = [];
  try {
    jsonl = (await readdir(sessionDir)).filter((entry) => entry.endsWith(".jsonl"));
    toStdout(`session directory: ${sessionDir} (${jsonl.length} JSONL file(s))`);
  } catch {
    toStdout(`session directory: unavailable (${sessionDir})`);
  }
  if (jsonl.length > 0) {
    const newest = (await Promise.all(jsonl.map(async (entry) => ({
      entry,
      mtime: (await stat(join(sessionDir, entry))).mtimeMs,
    })))).sort((a, b) => b.mtime - a.mtime)[0];
    try {
      const transcript = parseJsonl(await readFile(join(sessionDir, newest.entry), "utf8"), {
        logger: deps.logger,
      });
      const recognition = recognizeClaudeSession(transcript);
      toStdout(
        recognition.recognized
          ? `session adapter: structurally compatible (${CLAUDE_SESSION_ADAPTER.name}, Claude Code ${recognition.detectedVersion}; ${isTestedClaudeVersion(recognition.detectedVersion) ? "canary-tested" : "untested version"})`
          : `session adapter: incompatible (${recognition.reasons.join("; ")})`,
      );
    } catch (error) {
      toStdout(`session adapter: probe failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  toStdout(`manifest directory: ${join(deps.cwd, ".claude", "washes")}`);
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
        ? partial.activeSessionId ?? null
        : normalizeSessionId(process.env.CLAUDE_CODE_SESSION_ID),
    pathHasClaude: partial?.pathHasClaude ?? pathHasClaude,
    confirmReview: partial?.confirmReview ?? confirmReview,
    reviewWash: partial?.reviewWash ?? (
      partial?.confirmReview ? undefined : interactiveReview
    ),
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
  if (argv[0] === "install") {
    const unknown = argv.slice(1).filter((arg) => arg !== "--force");
    if (unknown.length > 0) {
      runDeps.logger.error(`usage error: unknown install flag: ${unknown[0]}`);
      return EXIT_USAGE;
    }
    return installSlashCommand(runDeps, argv.includes("--force"));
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
