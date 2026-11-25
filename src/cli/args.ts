import { createRequire } from "node:module";
import type { WashMode, WashOptions } from "../core/index.js";
import { UsageError } from "../core/index.js";

export { UsageError };

const require = createRequire(import.meta.url);
const packageJson = require("../../package.json") as { version: string };

/** The repository or bundled-skill package is the single version source. */
export const VERSION = packageJson.version;

function defaults(): WashOptions {
  return {
    mode: "auto",
    turn: null,
    strategy: "default",
    hints: {},
    input: "auto",
    projectRoot: null,
    outputDir: ".claude/washes",
    dryRun: false,
    review: true,
    forceHeuristics: false,
    tokenCap: 800,
    resumeSmokeTest: false,
    samples: DEFAULT_SAMPLES,
    samplesRequested: DEFAULT_SAMPLES,
    force: false,
  };
}

const DEFAULT_SAMPLES = 3;
export const MAX_SAMPLES = 5;

/**
 * Parse `--samples N` (alias `--consistency N`): N<1 is a usage error (exit 4);
 * N>MAX_SAMPLES clamps to the cap (the notice is surfaced by `run` via the logger,
 * consistent with the other CLI notices). N=1 disables the ensemble (legacy).
 * Returns both the raw pre-clamp value and the clamped value so `run` can decide
 * whether to print the clamp notice without re-parsing argv.
 */
function parsePositiveInteger(flag: string, value: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new UsageError(`${flag} must be a positive integer (got "${value}")`);
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new UsageError(`${flag} must be a safe positive integer (got "${value}")`);
  }
  return n;
}

function parseSamples(flag: string, value: string): { raw: number; clamped: number } {
  const n = parsePositiveInteger(flag, value);
  return { raw: n, clamped: Math.min(n, MAX_SAMPLES) };
}

function requireValue(flag: string, value: string | undefined): string {
  if (value === undefined) {
    throw new UsageError(`flag ${flag} requires a value`);
  }
  return value;
}

function parseMode(value: string): WashMode {
  if (value === "open" || value === "closed" || value === "auto") {
    return value;
  }
  throw new UsageError(`--mode must be one of open|closed|auto (got "${value}")`);
}

function parseTurn(value: string): number {
  return parsePositiveInteger("--turn", value);
}

function parseTokenCap(value: string): number {
  return parsePositiveInteger("--token-cap", value);
}

/**
 * Hand-written flag parser (the grammar is small and closed — no runtime dep). Any
 * unknown flag is a usage error (exit 4). A bare positional argument is an
 * alias for `--hint`.
 */
export function parseArgs(argv: string[]): WashOptions {
  const opts = defaults();
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case "--mode":
        opts.mode = parseMode(requireValue(arg, argv[++i]));
        break;
      case "--turn":
        opts.turn = parseTurn(requireValue(arg, argv[++i]));
        break;
      case "--conservative":
        opts.strategy = "conservative";
        break;
      case "--aggressive":
        opts.strategy = "aggressive";
        break;
      case "--hint":
        opts.hints.free = requireValue(arg, argv[++i]);
        break;
      case "--since":
        opts.hints.since = requireValue(arg, argv[++i]);
        break;
      case "--before":
        opts.hints.before = requireValue(arg, argv[++i]);
        break;
      case "--after":
        opts.hints.after = requireValue(arg, argv[++i]);
        break;
      case "--keep":
        opts.hints.keep = requireValue(arg, argv[++i]);
        break;
      case "--avoid":
        opts.hints.avoid = requireValue(arg, argv[++i]);
        break;
      case "--input":
        opts.input = requireValue(arg, argv[++i]);
        break;
      case "--project-root":
        opts.projectRoot = requireValue(arg, argv[++i]);
        break;
      case "--output-dir":
        opts.outputDir = requireValue(arg, argv[++i]);
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--review":
        opts.review = true;
        break;
      case "--force":
        opts.force = true;
        break;
      case "--heuristics-only":
      case "--no-model":
        opts.forceHeuristics = true;
        break;
      case "--samples":
      case "--consistency": {
        const parsed = parseSamples(arg, requireValue(arg, argv[++i]));
        opts.samples = parsed.clamped;
        opts.samplesRequested = parsed.raw;
        break;
      }
      case "--token-cap":
        opts.tokenCap = parseTokenCap(requireValue(arg, argv[++i]));
        break;
      case "--resume-smoke-test":
        opts.resumeSmokeTest = true;
        break;
      case "--help":
      case "-h":
      case "--version":
        // Handled by `run` before pipeline dispatch; parsing continues harmlessly.
        break;
      default:
        if (arg.startsWith("-")) {
          throw new UsageError(`unknown flag: ${arg}`);
        } else {
          positionals.push(arg);
        }
    }
  }

  if (positionals.length > 0 && opts.hints.free === undefined) {
    opts.hints.free = positionals.join(" ");
  }

  return opts;
}

export function wantsHelp(argv: string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

export function wantsVersion(argv: string[]): boolean {
  return argv.includes("--version");
}

export const HELP_TEXT = `wash-session [subcommand] [flags]

Prefix-preserving Claude Code session surgery (/wash).

Subcommands:
  doctor                        check Claude, session location, and adapter compatibility

Mode & boundary:
  --mode <open|closed|auto>     resolved mode (default: auto)
  --turn <N>                    advanced fallback; logical turn -> record boundary
  --conservative                preserve more (larger prefix), remove smaller suffix
  --aggressive                  preserve less, remove larger suffix

Hints (semantic, non-exact):
  --hint "<text>"               general context; does not assert contamination
  --since "<text>"
  --before "<text>"
  --after "<text>"
  --keep "<text>"               must preserve; does not assert contamination
  --avoid "<text>"

I/O & flow:
  --input <auto|path>           source selection (default: auto)
  --project-root <dir>          explicit owner for repo state and Wash artifacts
  --output-dir <dir>            in-project manifest dir (default: .claude/washes)
  --dry-run                     analyze + show; write nothing
  --review                      retained compatibility flag; review is mandatory
  --force                       wash even if the session looks clean (bypass both clean-session gates)

Analyzer:
  --heuristics-only             force the heuristic backend
  --no-model                    alias for --heuristics-only
  --samples <N>                 model-path self-consistency samples (default 3, cap 5;
  --consistency <N>             N=1 disables the ensemble). Alias --consistency.
                                Heuristic path ignores this flag.

Meta:
  --help                        show this help and exit 0
  --version                     print version and exit 0
  --token-cap <N>               replacement-tail token cap (default: 800)
  --resume-smoke-test           real tool-free resume loader canary (default: off)

Exit codes:
  0  success / dry-run / help
  2  validation failed
  3  abort (unknown record in modified region / no clone possible)
  4  usage error
`;

export function printHelp(write: (msg: string) => void): void {
  write(HELP_TEXT);
}
