import type { WashMode, WashOptions } from "../core/index.js";
import { UsageError } from "../core/index.js";

export { UsageError };

export const VERSION = "0.1.0";

/** Deferred flags: parsed, collected, surfaced as a "not yet implemented" notice. */
const DEFERRED_VALUE_FLAGS = new Set(["--provider"]);
const DEFERRED_BOOL_FLAGS = new Set([
  "--rewrite-happy-path",
  "--distill-prefix",
  "--distill-all",
  "--compress-prefix",
  "--preserve-user-turns",
]);

function defaults(): WashOptions {
  return {
    mode: "auto",
    turn: null,
    strategy: "default",
    hints: {},
    input: "auto",
    outputDir: ".claude/washes",
    dryRun: false,
    review: false,
    forceHeuristics: false,
    tokenCap: 800,
    resumeSmokeTest: false,
    deferredFlags: [],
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
function parseSamples(flag: string, value: string): { raw: number; clamped: number } {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 1) {
    throw new UsageError(`${flag} must be a positive integer (got "${value}")`);
  }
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
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 1) {
    throw new UsageError(`--turn must be a positive integer (got "${value}")`);
  }
  return n;
}

function parseTokenCap(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 1) {
    throw new UsageError(`--token-cap must be a positive integer (got "${value}")`);
  }
  return n;
}

/**
 * Hand-written flag parser (the grammar is small and closed — no runtime dep). Any
 * unknown flag is a usage error (exit 4). Deferred flags parse into
 * `deferredFlags` without error. A bare positional argument is an
 * alias for `--hint`.
 */
export function parseArgs(argv: string[]): WashOptions {
  const opts = defaults();
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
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
        if (DEFERRED_VALUE_FLAGS.has(arg)) {
          requireValue(arg, argv[++i]);
          opts.deferredFlags.push(arg);
        } else if (DEFERRED_BOOL_FLAGS.has(arg)) {
          opts.deferredFlags.push(arg);
        } else if (arg.startsWith("-")) {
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

Mode & boundary:
  --mode <open|closed|auto>     resolved mode (default: auto)
  --turn <N>                    advanced fallback; logical turn -> record boundary
  --conservative                preserve more (larger prefix), remove smaller suffix
  --aggressive                  preserve less, remove larger suffix

Hints (semantic, non-exact):
  --hint "<text>"               (positional "<text>" is an alias for --hint)
  --since "<text>"
  --before "<text>"
  --after "<text>"
  --keep "<text>"
  --avoid "<text>"

I/O & flow:
  --input <auto|path>           source selection (default: auto)
  --output-dir <dir>            manifest output dir (default: .claude/washes)
  --dry-run                     analyze + show; write nothing
  --review                      show boundary + alternatives + tail; confirm before writing
  --force                       wash even if the session looks clean (bypass both clean-session gates)

Analyzer:
  --heuristics-only             force the heuristic backend
  --no-model                    alias for --heuristics-only
  --samples <N>                 model-path self-consistency samples (default 3, cap 5;
  --consistency <N>             N=1 disables the ensemble). Alias --consistency.
                                Heuristic path ignores this flag.

Deferred (parsed, "not yet implemented", non-error, no-op):
  --rewrite-happy-path
  --distill-prefix
  --distill-all
  --compress-prefix
  --preserve-user-turns
  --provider <name>

Meta:
  --help                        show this help and exit 0
  --version                     print version and exit 0
  --token-cap <N>               replacement-tail token cap (default: 800)
  --resume-smoke-test           gated resume smoke test (default: off)

Exit codes:
  0  success / dry-run / help
  2  validation failed
  3  abort (unknown record in modified region / no clone possible)
  4  usage error
`;

export function printHelp(write: (msg: string) => void): void {
  write(HELP_TEXT);
}
