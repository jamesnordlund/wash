import { describe, it, expect } from "vitest";
import { parseJsonl, parseExport } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "./load.js";

const deps = { logger: silentLogger };

describe("JSONL fixtures parse and carry their structural marker", () => {
  it("user-correction: a user record matches the correction pattern", () => {
    const t = parseJsonl(loadFixture("user-correction.jsonl"), deps);
    expect(t.records).toHaveLength(4);
    const texts = t.records
      .filter((r) => r.type === "user")
      .map((r) => JSON.stringify(r.parsed));
    expect(texts.some((s) => /that's wrong/i.test(s))).toBe(true);
    expect(t.washInvocationIndex).toBeNull();
  });

  it("clean-trivial-removal: a strong early reset survives the guard but 52 records make a one-turn tail cut trivial", () => {
    const t = parseJsonl(loadFixture("clean-trivial-removal.jsonl"), deps);
    expect(t.records).toHaveLength(52);
    const blob = t.records.map((r) => r.raw).join("\n");
    expect(/start over from scratch/i.test(blob)).toBe(true);
  });

  it("recovered-early-blip: an early correction then passing-test recovery", () => {
    const t = parseJsonl(loadFixture("recovered-early-blip.jsonl"), deps);
    const blob = t.records.map((r) => r.raw).join("\n");
    expect(/that's wrong/i.test(blob)).toBe(true);
    expect(/tests passed/i.test(blob)).toBe(true);
  });

  it("late-sustained-degradation: an early blip then a late repeated failed loop", () => {
    const t = parseJsonl(loadFixture("late-sustained-degradation.jsonl"), deps);
    expect(t.toolPairs.length).toBeGreaterThanOrEqual(2);
    const errors = t.records.filter(
      (r) => r.toolResultIds.length > 0 && /error/i.test(r.raw),
    );
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });

  it("repeated-failed-loop: ≥2 tool pairs on repeated failures", () => {
    const t = parseJsonl(loadFixture("repeated-failed-loop.jsonl"), deps);
    expect(t.toolPairs.length).toBeGreaterThanOrEqual(2);
  });

  it("resolved-with-evidence: contains passing-test evidence", () => {
    const t = parseJsonl(loadFixture("resolved-with-evidence.jsonl"), deps);
    const blob = t.records.map((r) => r.raw).join("\n");
    expect(/passed/i.test(blob)).toBe(true);
    expect(t.toolPairs.length).toBeGreaterThanOrEqual(1);
  });

  it("unresolved: parses cleanly with no resolution evidence", () => {
    const t = parseJsonl(loadFixture("unresolved.jsonl"), deps);
    expect(t.records.length).toBeGreaterThan(0);
    const blob = t.records.map((r) => r.raw).join("\n");
    expect(/passed|confirmed/i.test(blob)).toBe(false);
  });

  it("sidechain: yields a non-empty sidechainSpans", () => {
    const t = parseJsonl(loadFixture("sidechain.jsonl"), deps);
    expect(t.sidechainSpans.length).toBeGreaterThanOrEqual(1);
    const span = t.sidechainSpans[0];
    expect(span.endIndex).toBeGreaterThan(span.startIndex);
  });

  it("unknown-type-in-prefix: unknown type classified and retained early", () => {
    const t = parseJsonl(loadFixture("unknown-type-in-prefix.jsonl"), deps);
    expect(t.schemaFingerprint.observed_record_types).toContain("unknown");
    const unknownIdx = t.records.findIndex((r) => r.type === "unknown");
    expect(unknownIdx).toBeGreaterThanOrEqual(0);
    expect(unknownIdx).toBeLessThan(t.records.length - 1);
    expect(t.records[unknownIdx].raw).toContain("telemetry-beacon");
  });

  it("unknown-type-in-modified-region: unknown type near the tail", () => {
    const t = parseJsonl(loadFixture("unknown-type-in-modified-region.jsonl"), deps);
    const unknownIdx = t.records.findIndex((r) => r.type === "unknown");
    expect(unknownIdx).toBeGreaterThanOrEqual(0);
    // sits after the correction (contamination onset), i.e. in the modified region
    expect(unknownIdx).toBeGreaterThanOrEqual(2);
  });

  it("post-contamination-compaction: compactionIndices non-empty", () => {
    const t = parseJsonl(loadFixture("post-contamination-compaction.jsonl"), deps);
    expect(t.compactionIndices.length).toBeGreaterThanOrEqual(1);
    expect(t.records[t.compactionIndices[0]].isCompaction).toBe(true);
  });

  it("wash-invocation-tail: washInvocationIndex set, strictly before the end", () => {
    const t = parseJsonl(loadFixture("wash-invocation-tail.jsonl"), deps);
    expect(t.washInvocationIndex).not.toBeNull();
    const wi = t.washInvocationIndex as number;
    expect(wi).toBeGreaterThan(0);
    expect(wi).toBeLessThan(t.records.length);
  });

  it("ideal-illegal-boundary: an assistant tool_use precedes its tool_result", () => {
    const t = parseJsonl(loadFixture("ideal-illegal-boundary.jsonl"), deps);
    expect(t.toolPairs.length).toBeGreaterThanOrEqual(1);
    const pair = t.toolPairs[0];
    expect(pair.userIndex).toBe(pair.assistantIndex + 1);
  });

  it("crlf-utf8: raw retains CR and multibyte characters byte-for-byte", () => {
    const raw = loadFixture("crlf-utf8.jsonl");
    const t = parseJsonl(raw, deps);
    expect(t.records).toHaveLength(2);
    expect(t.records[0].raw.endsWith("\r")).toBe(true);
    expect(t.records[0].raw).toContain("日本語");
    expect(t.records[0].raw).toContain("🚀");
    // JSON.parse still succeeds despite the trailing CR
    expect(t.records[0].parsed).not.toBeNull();
  });
});

describe("text fixtures parse via parseExport", () => {
  it("export.txt yields ordered user/assistant turns with a correction", () => {
    const t = parseExport(loadFixture("export.txt"), deps);
    expect(t.records.length).toBeGreaterThanOrEqual(4);
    expect(t.records[0].type).toBe("user");
    expect(t.records[1].type).toBe("assistant");
    const corrected = t.records.some(
      (r) => (r.parsed as { isCorrection?: boolean }).isCorrection === true,
    );
    expect(corrected).toBe(true);
  });

  it("stdin.txt parses into alternating turns", () => {
    const t = parseExport(loadFixture("stdin.txt"), deps);
    expect(t.records.length).toBeGreaterThanOrEqual(4);
    expect(t.records[0].type).toBe("user");
  });
});
