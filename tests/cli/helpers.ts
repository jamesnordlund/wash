import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock, UuidGen, Logger } from "../../src/core/index.js";
import type { RunDeps } from "../../src/cli/index.js";
import { MockBackend } from "../../src/analyzer/index.js";
import type { AnalyzerProposal } from "../../src/analyzer/index.js";
import { loadFixture } from "../fixtures/load.js";

export function fixedClock(): Clock {
  return { now: () => new Date("2026-07-07T21:14:33.000Z") };
}

export function seqUuidGen(): UuidGen {
  let n = 0;
  return { next: () => `u-${n++}` };
}

export function recordingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    logger: {
      info: (m) => lines.push(m),
      warn: (m) => lines.push(m),
      error: (m) => lines.push(m),
    },
  };
}

/**
 * Stage a fixture as a live source `.jsonl` in a temp project dir. Returns the
 * original path (used directly as `--input`), so the pipeline snapshots it and
 * never touches the live file.
 */
export async function stageInput(fixtureName: string): Promise<{
  dir: string;
  originalPath: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "wash-input-"));
  const projectDir = join(dir, "project");
  await mkdir(projectDir, { recursive: true });
  const originalPath = join(projectDir, "sess.jsonl");
  await writeFile(originalPath, loadFixture(fixtureName), "utf8");
  return { dir, originalPath, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * A temp cwd so backups/manifests/gitignore land in an isolated tree. Injected as
 * `deps.cwd`; the process cwd is never changed, so cli/e2e tests are parallel-safe.
 * `realpathSync` normalizes the macOS `/var` -> `/private/var` symlink so path
 * assertions against the injected cwd match.
 */
export async function tempCwd(): Promise<{ cwd: string; cleanup: () => Promise<void> }> {
  const cwd = realpathSync(await mkdtemp(join(tmpdir(), "wash-cwd-")));
  return {
    cwd,
    cleanup: async () => {
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

export function proposal(overrides: Partial<AnalyzerProposal> = {}): AnalyzerProposal {
  return {
    verifiedFacts: [],
    userInstructions: [],
    agentSpeculation: [],
    failedHypotheses: [],
    refutedHypotheses: [],
    toolObservations: [],
    testResults: [],
    codeEdits: [],
    revertedEdits: [],
    openQuestions: [],
    negativeConstraints: [],
    boundaryCandidates: [],
    resolutionEvidence: { resolved: false, evidence: [] },
    relevantFiles: [],
    ...overrides,
  };
}

export function baseDeps(
  cwd: string,
  fixed: Partial<AnalyzerProposal> = {},
): Partial<RunDeps> & { lines: string[] } {
  const { logger, lines } = recordingLogger();
  return {
    lines,
    clock: fixedClock(),
    uuid: seqUuidGen(),
    logger,
    backend: new MockBackend(proposal(fixed)),
    homeDir: cwd,
    cwd,
    interactive: false,
    pathHasClaude: () => false,
    confirmReview: () => Promise.resolve(true),
  };
}
