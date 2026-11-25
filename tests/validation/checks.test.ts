import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, appendFile, readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateClone, hashFile, resumeSmokeTest } from "../../src/validation/index.js";
import { checkReplacementPresent } from "../../src/validation/checks.js";
import { JsonlCloneWriter } from "../../src/clone-writer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { ReplacementTail } from "../../src/replacement-tail/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";
import { stageSource, tail, fixedClock, seqUuidGen } from "../clone-writer/helpers.js";

const parserDeps = { logger: silentLogger };

describe("checkReplacementPresent", () => {
  const approved = tail({ syntheticUserMessage: 'Use "café".\nPath C:\\work\tDone.' });
  const content = approved.syntheticUserMessage;
  const leaf = { type: "user", uuid: "leaf", message: { role: "user", content } };
  const rawLeaf = JSON.stringify(leaf).replace("é", "\\u00e9");

  it.each(["", "\n", "\r\n"])("accepts the exact decoded text with ending %j", (ending) => {
    expect(checkReplacementPresent(rawLeaf + ending, approved, leaf.uuid).ok).toBe(true);
  });

  it.each([
    ["prefix record only", rawLeaf + '\n{"type":"mode"}'],
    [
      "partial text",
      JSON.stringify({ ...leaf, message: { role: "user", content: content.slice(1) } }),
    ],
    [
      "extra text",
      JSON.stringify({ ...leaf, message: { role: "user", content: content + " Extra" } }),
    ],
    ["wrong role", JSON.stringify({ ...leaf, message: { role: "assistant", content } })],
    ["wrong type", JSON.stringify({ ...leaf, type: "assistant" })],
    ["wrong UUID", JSON.stringify({ ...leaf, uuid: "other" })],
    [
      "block content",
      JSON.stringify({
        ...leaf,
        message: { role: "user", content: [{ type: "text", text: content }] },
      }),
    ],
    ["invalid final JSON", rawLeaf + "\ninvalid"],
    ["empty clone", ""],
  ])("rejects %s", (_name, cloneText) => {
    expect(checkReplacementPresent(cloneText + "\n", approved, leaf.uuid).ok).toBe(false);
  });
});

function writerDeps(cwd: string) {
  return { uuid: seqUuidGen(), clock: fixedClock(), logger: silentLogger, cwd };
}

async function writeClone(
  req: Parameters<typeof JsonlCloneWriter.stage>[0],
  deps: Parameters<typeof JsonlCloneWriter.stage>[1],
) {
  const staged = await JsonlCloneWriter.stage(req, deps);
  return JsonlCloneWriter.publish(staged, deps);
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
  const result = await writeClone(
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
  await writeFile(
    manifestPath,
    JSON.stringify({
      version: "0.3",
      replacement_tail: { claim_ids: tail(tailOverride).claims.map((claim) => claim.id) },
      evidence_backed_claims: tail(tailOverride).claims.map((claim) => ({
        id: claim.id,
        kind: claim.kind,
        text: claim.text,
        origin: claim.origin,
        evidence: claim.evidence.map((evidence) => ({
          record_index: evidence.recordIndex,
          source_record_sha256: evidence.sourceRecordSha256,
        })),
      })),
      artifact_integrity: {
        algorithm: "sha256",
        source_snapshot_sha256: await hashFile(staged.source.snapshotPath),
        clone_sha256: await hashFile(result.clonePath),
      },
    }),
    "utf8",
  );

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
    sourceSnapshotPath: staged.source.snapshotPath,
    expectedSessionId: result.newSessionId,
    expectedLeafUuid: result.expectedLeafUuid,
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
      sourceSnapshotPath: b.sourceSnapshotPath,
      expectedSessionId: b.expectedSessionId,
      expectedLeafUuid: b.expectedLeafUuid,
    });

    expect(report.ok).toBe(true);
    // Provenance is external; the vendor JSONL contains native records only.
    const cloneText = await readFile(b.clonePath, "utf8");
    expect(cloneText).not.toContain("wash-provenance");
    expect(cloneText).not.toContain("washClone");
    const ids = report.checks.map((c) => c.id).sort();
    expect(ids).toEqual(
      [
        "clone-exists",
        "claim-provenance",
        "effective-leaf",
        "jsonl-syntax",
        "manifest-integrity",
        "manifest-written",
        "no-forbidden-framing",
        "ordering",
        "original-unmodified",
        "prefix-preserved",
        "removed-tail-absent",
        "replacement-present",
        "schema-known",
        "session-identity",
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
      sourceSnapshotPath: b.sourceSnapshotPath,
      expectedSessionId: b.expectedSessionId,
      expectedLeafUuid: b.expectedLeafUuid,
    });

    const orig = report.checks.find((c) => c.id === "original-unmodified")!;
    expect(orig.ok).toBe(true);
  });

  it("accepts a concurrent append when the immutable snapshot remains an exact prefix", async () => {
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
      sourceSnapshotPath: b.sourceSnapshotPath,
      expectedSessionId: b.expectedSessionId,
      expectedLeafUuid: b.expectedLeafUuid,
    });

    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "original-unmodified")!.detail).toMatch(/append/i);
  });

  it("fails source integrity on a non-append mutation", async () => {
    const b = await buildClone(cwd, "crlf-utf8.jsonl", "sess-cr", 1);
    cleanupDir = b.staged.dir;
    const original = await readFile(b.originalPath!, "utf8");
    await writeFile(b.originalPath!, original.replace("Café", "Cafe"), "utf8");

    const report = await validateClone({
      clonePath: b.clonePath,
      originalPath: b.originalPath,
      originalHashBefore: b.hashBefore,
      preserveThroughIndex: b.preserveThroughIndex,
      removedIndices: b.removedIndices,
      tail: b.tail,
      manifestPath: b.manifestPath,
      sourceSnapshotPath: b.sourceSnapshotPath,
      expectedSessionId: b.expectedSessionId,
      expectedLeafUuid: b.expectedLeafUuid,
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
      sourceSnapshotPath: b.sourceSnapshotPath,
      expectedSessionId: b.expectedSessionId,
      expectedLeafUuid: b.expectedLeafUuid,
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
      sourceSnapshotPath: b.sourceSnapshotPath,
      expectedSessionId: b.expectedSessionId,
      expectedLeafUuid: b.expectedLeafUuid,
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
      expectedLeafUuid: "missing-leaf",
    });
    expect(report.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "clone-exists")!.ok).toBe(false);
    expect(report.checks.find((c) => c.id === "manifest-written")!.ok).toBe(false);
  });

  it("resumeSmokeTest validates a real-loader response through an injected process", async () => {
    await expect(
      resumeSmokeTest("any-session", "expected corrective tail", {
        cwd,
        runProcess: async (args) => {
          expect(args).toContain("--resume");
          expect(args).toContain("--no-session-persistence");
          expect(args).toContain("--tools");
          return {
            stdout: JSON.stringify({
              session_id: "any-session",
              result: JSON.stringify({
                loaded: true,
                prior_user_message: "expected corrective tail",
              }),
            }),
            stderr: "",
            code: 0,
          };
        },
      }),
    ).resolves.toBe(true);
  });

  it("resumeSmokeTest rejects fallback sessions and responses not bound to the corrective tail", async () => {
    const runProcess = async () => ({
      stdout: JSON.stringify({
        session_id: "different-session",
        result: JSON.stringify({
          loaded: true,
          prior_user_message: "different tail",
        }),
      }),
      stderr: "",
      code: 0,
    });
    await expect(
      resumeSmokeTest("expected-session", "expected tail", {
        cwd,
        runProcess,
      }),
    ).resolves.toBe(false);

    await expect(
      resumeSmokeTest("expected-session", "expected tail", {
        cwd,
        runProcess: async () => ({
          stdout: JSON.stringify({
            session_id: "expected-session",
            result: JSON.stringify({ loaded: true, prior_user_message: "wrong tail" }),
          }),
          stderr: "",
          code: 0,
        }),
      }),
    ).resolves.toBe(false);
  });
});
