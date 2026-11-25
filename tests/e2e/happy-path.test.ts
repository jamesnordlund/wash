import { describe, it, expect, vi } from "vitest";
import { readFile as readFileP, readdir as readdirP } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { run } from "../../src/cli/index.js";
import { validateClone } from "../../src/validation/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { stageInput, tempCwd, baseDeps } from "../cli/helpers.js";
import { silentLogger } from "../fixtures/load.js";

function captureStdout() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(chunk.toString());
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

/**
 * End-to-end happy path. Auto mode on the `user-correction` fixture
 * with the MockAnalyzerBackend + fixed Clock/UuidGen. Proves the full pipeline
 * produces a resumable clone + manifest, that the produced clone independently
 * passes `validateClone`, that the resume command is presented on stdout, and that
 * the original session bytes are byte-for-byte unchanged.
 *
 * A single high-confidence boundary candidate (preserve records 0..1, remove the
 * user-correction tail 2..3) is supplied so confidence is `high` and no review
 * gate blocks the write — keeping the run deterministic and non-interactive.
 */
describe("e2e happy path (auto mode, user-correction fixture)", () => {
  it("produces a clone + manifest, passes validateClone, presents resume, leaves original untouched", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();

    // Capture the exact source bytes before the run.
    const originalBytesBefore = await readFileP(originalPath);

    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        {
          idealIndex: 1,
          confidence: "high",
          summary: "last stable point before the user correction",
          evidence: ["the user corrected the assistant at the next turn"],
        },
      ],
      failedHypotheses: [{ text: "rewriting the whole module from scratch", recordIndex: 1 }],
      negativeConstraints: ["rewriting the module instead of renaming"],
      verifiedFacts: [
        { text: "the task is a class rename", recordIndex: 0, evidence: "user statement" },
      ],
    });

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--mode", "auto", "--heuristics-only"], deps);
    restore();

    // 1. Success + resume command is the sole clean stdout line.
    expect(code).toBe(0);
    expect(stdout.join("").trim()).toBe("claude --resume u-0");

    // 2. Clone written in the source project dir, filename stem == newSessionId.
    const projectDir = join(originalPath, "..");
    const projectEntries = await readdirP(projectDir);
    expect(projectEntries).toContain("u-0.jsonl");
    const clonePath = join(projectDir, "u-0.jsonl");
    const cloneText = await readFileP(clonePath, "utf8");
    // Every record in the clone carries the new sessionId (chain consistency).
    const cloneRecords = parseJsonl(cloneText, { logger: silentLogger }).records;
    for (const r of cloneRecords.filter((rec) => rec.sessionId !== null)) {
      expect(r.sessionId).toBe("u-0");
    }

    // 3. Manifest JSON + Markdown written under the injected cwd's output dir.
    const washesDir = join(cwd, ".claude", "washes");
    const washEntries = await readdirP(washesDir);
    const manifestJson = washEntries.find((e) => e.endsWith("-wash.json"));
    const manifestMd = washEntries.find((e) => e.endsWith("-wash.md"));
    expect(manifestJson).toBeDefined();
    expect(manifestMd).toBeDefined();
    expect(manifestJson!).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-wash\.json$/);

    // The manifest records the resumable session + resume command.
    const manifest = JSON.parse(await readFileP(join(washesDir, manifestJson!), "utf8"));
    expect(manifest.whitewashed_session.session_id).toBe("u-0");
    expect(manifest.whitewashed_session.resume_command).toBe("claude --resume u-0");
    expect(manifest.replacement_tail.active_context_mentions_prior_agent_failure).toBe(false);

    // 4. The produced clone independently passes validateClone.
    //    Derive the actual boundary from the manifest (do not hardcode the
    //    detector's snap decision). Feed the pre-run bytes' hash as the "before"
    //    hash so `original-unmodified` genuinely compares before/after.
    const preserveThroughIndex = manifest.boundary.preserve_through.message_index;
    const sourceRecordCount = parseJsonl(originalBytesBefore.toString("utf8"), {
      logger: silentLogger,
    }).records.length;
    const removedIndices: number[] = [];
    for (let i = preserveThroughIndex + 1; i < sourceRecordCount; i++) {
      removedIndices.push(i);
    }
    const originalHashBefore = createHash("sha256").update(originalBytesBefore).digest("hex");
    const report = await validateClone({
      clonePath,
      originalPath,
      originalHashBefore,
      preserveThroughIndex,
      removedIndices,
      tail: {
        syntheticUserMessage: manifest.replacement_tail.synthetic_user_message,
        syntheticAssistantMessage: manifest.replacement_tail.synthetic_assistant_message,
        recordsWritten: manifest.replacement_tail.records_written,
        tokenEstimate: 0,
        mode: manifest.mode === "closed" ? "closed" : "open",
        claims: manifest.evidence_backed_claims.map(
          (claim: {
            id: string;
            kind: "verified-fact" | "failed-path" | "canonical-direction";
            text: string;
            origin: "transcript" | "reviewer";
            evidence: { record_index: number; source_record_sha256: string }[];
          }) => ({
            id: claim.id,
            kind: claim.kind,
            text: claim.text,
            origin: claim.origin,
            evidence: claim.evidence.map((evidence) => ({
              recordIndex: evidence.record_index,
              sourceRecordSha256: evidence.source_record_sha256,
            })),
          }),
        ),
      },
      manifestPath: join(washesDir, manifestJson!),
      expectedLeafUuid: "u-1",
    });
    // Every check must be green on a well-formed clone — including
    // `original-unmodified` against the real before-hash.
    const failed = report.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`);
    expect(failed).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checks.find((c) => c.id === "original-unmodified")?.ok).toBe(true);

    // 5. Original session bytes are byte-for-byte unchanged.
    const originalBytesAfter = await readFileP(originalPath);
    expect(originalBytesAfter.equals(originalBytesBefore)).toBe(true);

    // 6. A byte-for-byte backup was kept.
    const backups = await readdirP(join(washesDir, "backups"));
    expect(backups.length).toBe(1);
    expect(
      (await readFileP(join(washesDir, "backups", backups[0]))).equals(originalBytesBefore),
    ).toBe(true);

    await cleanIn();
    await cleanCwd();
  });
});
