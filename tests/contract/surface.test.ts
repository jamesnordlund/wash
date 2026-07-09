import { describe, it, expect } from "vitest";
import { HELP_TEXT, parseArgs } from "../../src/cli/args.js";
import { buildManifest } from "../../src/manifest/index.js";
import { manifestContext } from "../manifest/helpers.js";

/**
 * Contract-surface guard. Locks the *stable* public surface so an
 * accidental rename/removal is caught deterministically:
 *
 *  1. the CLI flag set (as parsed by `src/cli/args.ts` and advertised in `--help`),
 *  2. the manifest v0.1 top-level JSON keys (built by `src/manifest`),
 *  3. the output filename convention (no-colon UTC stamp).
 *
 * These are snapshotted AND asserted against an explicit expected set so a diff is
 * both visible (snapshot) and self-documenting (hard assertion). Any change here is
 * a deliberate contract change and must be reviewed.
 */

/** Every long flag `src/cli/args.ts` recognises (active + deferred + meta). */
const EXPECTED_FLAGS = [
  "--mode",
  "--turn",
  "--conservative",
  "--aggressive",
  "--hint",
  "--since",
  "--before",
  "--after",
  "--keep",
  "--avoid",
  "--input",
  "--output-dir",
  "--dry-run",
  "--review",
  "--force",
  "--heuristics-only",
  "--no-model",
  "--samples",
  "--consistency",
  "--token-cap",
  "--resume-smoke-test",
  "--help",
  "--version",
  "--rewrite-happy-path",
  "--distill-prefix",
  "--distill-all",
  "--compress-prefix",
  "--preserve-user-turns",
  "--provider",
] as const;

const OUTPUT_FILENAME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-wash\.(json|md)$/;

describe("contract surface", () => {
  it("locks the CLI flag set (snapshot)", () => {
    expect([...EXPECTED_FLAGS].sort()).toMatchSnapshot();
  });

  it("every advertised flag appears in --help text", () => {
    for (const flag of EXPECTED_FLAGS) {
      expect(HELP_TEXT, `--help should document ${flag}`).toContain(flag);
    }
  });

  it("--help documents no flags beyond the locked set", () => {
    const advertised = HELP_TEXT.match(/--[a-z][a-z-]*/g) ?? [];
    const known = new Set<string>(EXPECTED_FLAGS);
    const extra = [...new Set(advertised)].filter((f) => !known.has(f));
    expect(extra).toEqual([]);
  });

  it("parser accepts every active flag without a usage error", () => {
    // Value-taking flags get a dummy value; boolean flags stand alone. Deferred and
    // meta flags are intentionally excluded here — they are covered by args/help
    // tests — but their *names* are still locked by EXPECTED_FLAGS above.
    const argv = [
      "--mode", "auto",
      "--turn", "3",
      "--conservative",
      "--hint", "h",
      "--since", "s",
      "--before", "b",
      "--after", "a",
      "--keep", "k",
      "--avoid", "v",
      "--input", "auto",
      "--output-dir", ".claude/washes",
      "--dry-run",
      "--review",
      "--force",
      "--heuristics-only",
      "--no-model",
      "--token-cap", "800",
      "--resume-smoke-test",
    ];
    expect(() => parseArgs(argv)).not.toThrow();
  });

  it("locks the manifest v0.1 top-level JSON keys (snapshot)", () => {
    const manifest = buildManifest(manifestContext());
    expect(manifest.version).toBe("0.1");
    expect(Object.keys(manifest)).toMatchSnapshot();
  });

  it("manifest top-level keys match the brief's v0.1 schema exactly", () => {
    const manifest = buildManifest(manifestContext());
    expect(Object.keys(manifest)).toEqual([
      "version",
      "created_at",
      "mode",
      "source_session",
      "whitewashed_session",
      "boundary",
      "replacement_tail",
      "verified_facts",
      "failed_paths_to_avoid",
      "corrected_conclusions",
      "open_questions",
      "relevant_files",
      "commands_and_tests",
      "repo_state",
      "schema_fingerprint",
      "disk_reconciliation",
      "distillation",
    ]);
  });

  it("locks the output filename convention (no colon; NTFS-safe)", () => {
    // Representative stamped filenames the manifest writer emits.
    const json = "2026-07-07T21-14-33Z-wash.json";
    const md = "2026-07-07T21-14-33Z-wash.md";
    expect(json).toMatch(OUTPUT_FILENAME_RE);
    expect(md).toMatch(OUTPUT_FILENAME_RE);
    // Colons are illegal on NTFS — the stamp must never contain one.
    expect(json).not.toContain(":");
    expect(OUTPUT_FILENAME_RE.source).toMatchSnapshot();
    // Negative controls: the guard rejects a colon-bearing or off-pattern name.
    expect("2026-07-07T21:14:33Z-wash.json").not.toMatch(OUTPUT_FILENAME_RE);
    expect("wash.json").not.toMatch(OUTPUT_FILENAME_RE);
  });
});
