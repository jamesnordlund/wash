import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, appendFile, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateClone, hashFile, resumeSmokeTest } from "../../src/validation/index.js";
import { JsonlCloneWriter } from "../../src/clone-writer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { ReplacementTail } from "../../src/replacement-tail/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";
import { stageSource, tail, fixedClock, seqUuidGen } from "../clone-writer/helpers.js";

const parserDeps = { logger: silentLogger };

function writerDeps(cwd: string) {
  return { uuid: seqUuidGen(), clock: fixedClock(), logger: silentLogger, cwd };
}

/**
 * Produce a real clone + a manifest stub, returning the ValidationContext pieces.
 * The writer's backup lands under the injected `cwd` so the test stays hermetic
 * without mutating the process cwd.
 */
async function buildClone(
  cwd: string,
  fixture: string,
  sessionId: string,
  preserveThroughIndex: number,
  tailOverride: Partial<ReplacementTail> = {},
) {
  const staged = await stageSource(fixture, sessionId);
  const transcript = parseJsonl(loadFixture(fixture), parserDeps);
  const hashBefore = await hashFile(staged.source.originalPath!);
  const result = await JsonlCloneWriter.write(
    {
      transcript,
      preserveThroughIndex,
      tail: tail(tailOverride),
      source: staged.source,
      newSessionId: "new-sess-123",
    },
    writerDeps(cwd),
  );

  const manifestPath = join(staged.dir, "2026-07-07T21-14-33Z-wash.json");
  await writeFile(manifestPath, JSON.stringify({ version: "0.1" }), "utf8");

  const removedIndices: number[] = [];
  for (let i = preserveThroughIndex + 1; i < transcript.records.length; i++) {
    removedIndices.push(i);
  }

  return {
    staged,
    clonePath: result.clonePath,
    originalPath: staged.source.originalPath,
    hashBefore,
    manifestPath,
    preserveThroughIndex,
    removedIndices,
    tail: tail(tailOverride),
  };
}

describe("validateClone (Tests 13, 20)", () => {
  let cwd: string;
  let cleanupDir: string | null = null;

  beforeEach(async () => {
    cwd = realpathSync(await mkdtemp(join(tmpdir(), "wash-valcwd-")));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
    if (cleanupDir) await rm(cleanupDir, { recursive: true, force: true });
    cleanupDir = null;
  });

  it("a fully-valid clone yields ok===true with every check green", async () => {
    const b = await buildClone(cwd, "resolved-with-evidence.jsonl", "sess-re", 3);
    cleanupDir = b.staged.dir;

    const report = await validateClone({
      clonePath: b.clonePath,
      originalPath: b.originalPath,
      originalHashBefore: b.hashBefore,
      preserveThroughIndex: b.preserveThroughIndex,
      removedIndices: b.removedIndices,
      tail: b.tail,
      manifestPath: b.manifestPath,
    });

    expect(report.ok).toBe(true);
    // The clone carries the provenance marker and it does not trip any check.
    const cloneText = await readFile(b.clonePath, "utf8");
    expect(cloneText).toContain('"type":"wash-provenance"');
    expect(cloneText).toContain('"washClone":true');
    const ids = report.checks.map((c) => c.id).sort();
    expect(ids).toEqual(
      [
        "clone-exists",
        "manifest-written",
        "no-forbidden-framing",
        "ordering",
        "original-unmodified",
        "prefix-preserved",
        "removed-tail-absent",
        "replacement-present",
        "tool-pair-consistency",
      ].sort(),
    );
    for (const c of report.checks) expect(c.ok).toBe(true);
  });

  it("original-unmodified passes when the original byte-hash is unchanged", async () => {
    const b = await buildClone(cwd, "crlf-utf8.jsonl", "sess-cr", 1);
    cleanupDir = b.staged.dir;

    const report = await validateClone({
      clonePath: b.clonePath,
      originalPath: b.originalPath,
      originalHashBefore: b.hashBefore,
      preserveThroughIndex: b.preserveThroughIndex,
      removedIndices: b.removedIndices,
      tail: b.tail,
      manifestPath: b.manifestPath,
    });

    const orig = report.checks.find((c) => c.id === "original-unmodified")!;
    expect(orig.ok).toBe(true);
  });

  it("original-unmodified FAILS if the original file was mutated during the wash", async () => {
    const b = await buildClone(cwd, "crlf-utf8.jsonl", "sess-cr", 1);
    cleanupDir = b.staged.dir;

    await appendFile(b.originalPath!, "\n{}\n");

    const report = await validateClone({
      clonePath: b.clonePath,
      originalPath: b.originalPath,
      originalHashBefore: b.hashBefore,
      preserveThroughIndex: b.preserveThroughIndex,
      removedIndices: b.removedIndices,
      tail: b.tail,
      manifestPath: b.manifestPath,
    });

    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "original-unmodified")!.ok).toBe(false);
  });

  it("injected forbidden phrase → no-forbidden-framing fails → ok===false", async () => {
    const b = await buildClone(cwd, "crlf-utf8.jsonl", "sess-cr", 1, {
      syntheticUserMessage: "Continue. Note: the previous assistant went down a failed trajectory.",
    });
    cleanupDir = b.staged.dir;

    const report = await validateClone({
      clonePath: b.clonePath,
      originalPath: b.originalPath,
      originalHashBefore: b.hashBefore,
      preserveThroughIndex: b.preserveThroughIndex,
      removedIndices: b.removedIndices,
      tail: b.tail,
      manifestPath: b.manifestPath,
    });

    expect(report.ok).toBe(false);
    const framing = report.checks.find((c) => c.id === "no-forbidden-framing")!;
    expect(framing.ok).toBe(false);
    expect(framing.detail).toMatch(/previous assistant|failed trajectory/i);
  });

  it("F-03: a split/zero-width forbidden phrase is caught by the ship gate", async () => {
    const b = await buildClone(cwd, "crlf-utf8.jsonl", "sess-cr", 1, {
      syntheticUserMessage:
        "Continue. Note: the previous-assistant went down a failed  trajectory.",
    });
    cleanupDir = b.staged.dir;

    const report = await validateClone({
      clonePath: b.clonePath,
      originalPath: b.originalPath,
      originalHashBefore: b.hashBefore,
      preserveThroughIndex: b.preserveThroughIndex,
      removedIndices: b.removedIndices,
      tail: b.tail,
      manifestPath: b.manifestPath,
    });

    expect(report.ok).toBe(false);
    const framing = report.checks.find((c) => c.id === "no-forbidden-framing")!;
    expect(framing.ok).toBe(false);
    expect(framing.detail).toMatch(/previous assistant|failed trajectory/i);
  });

  it("clone-exists fails when the clone path is missing", async () => {
    const report = await validateClone({
      clonePath: join(cwd, "does-not-exist.jsonl"),
      originalPath: null,
      originalHashBefore: null,
      preserveThroughIndex: 0,
      removedIndices: [],
      tail: tail(),
      manifestPath: join(cwd, "no-manifest.json"),
    });
    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "clone-exists")!.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "manifest-written")!.ok).toBe(false);
  });

  it("resumeSmokeTest is gated OFF by default and returns false without spawning", async () => {
    delete process.env.WASH_ENABLE_RESUME_SMOKE_TEST;
    await expect(resumeSmokeTest("any-session")).resolves.toBe(false);
  });
});
