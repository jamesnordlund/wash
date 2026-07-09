import { describe, it, expect } from "vitest";
import {
  buildLogicalTurns,
  buildToolPairs,
  buildSidechainSpans,
  turnToRecordBoundary,
} from "../../src/transcript-model/index.js";
import { UsageError } from "../../src/core/index.js";
import { rec, transcript } from "./fixtures.js";

describe("buildLogicalTurns + turnToRecordBoundary", () => {
  it("a turn spans a user message up to the next user message", () => {
    const records = [
      rec({ type: "user" }), // turn 1 start (0)
      rec({ type: "assistant" }), // turn 1 (1)
      rec({ type: "user" }), // turn 2 start (2)
      rec({ type: "assistant" }), // turn 2 (3)
      rec({ type: "assistant" }), // turn 2 (4)
    ].map((r, i) => ({ ...r, index: i }));

    const turns = buildLogicalTurns(records);
    expect(turns).toEqual([
      { turnNumber: 1, startIndex: 0, endIndex: 1 },
      { turnNumber: 2, startIndex: 2, endIndex: 4 },
    ]);
  });

  it("turnToRecordBoundary(N) maps to logicalTurns[N-1].endIndex", () => {
    const records = [
      rec({ type: "user" }),
      rec({ type: "assistant" }),
      rec({ type: "user" }),
      rec({ type: "assistant" }),
    ].map((r, i) => ({ ...r, index: i }));
    const turns = buildLogicalTurns(records);
    const t = transcript(records, { logicalTurns: turns });

    expect(turnToRecordBoundary(t, 1)).toBe(1);
    expect(turnToRecordBoundary(t, 2)).toBe(3);
  });

  it("throws UsageError when --turn N exceeds the logical turn count (B1)", () => {
    const records = [
      rec({ type: "user" }),
      rec({ type: "assistant" }),
    ].map((r, i) => ({ ...r, index: i }));
    const t = transcript(records, { logicalTurns: buildLogicalTurns(records) });

    expect(() => turnToRecordBoundary(t, 999)).toThrow(UsageError);
    expect(() => turnToRecordBoundary(t, 999)).toThrow(/out of range/);
    expect(() => turnToRecordBoundary(t, 999)).toThrow(/1 logical turn\b/);
  });

  it("throws UsageError when the transcript has no logical turns (B1)", () => {
    const records = [rec({ type: "assistant" })].map((r, i) => ({
      ...r,
      index: i,
    }));
    const t = transcript(records, { logicalTurns: [] });

    expect(() => turnToRecordBoundary(t, 1)).toThrow(UsageError);
    expect(() => turnToRecordBoundary(t, 1)).toThrow(/0 logical turns/);
  });

  it("tool-result user records do not start a new turn when isMessage is false", () => {
    const records = [
      rec({ type: "user" }), // turn 1 (0)
      rec({ type: "assistant", toolUseIds: ["toolu_1"] }), // (1)
      rec({ type: "user", toolResultIds: ["toolu_1"], isMessage: false }), // (2)
      rec({ type: "assistant" }), // (3)
    ].map((r, i) => ({ ...r, index: i }));

    const turns = buildLogicalTurns(records);
    expect(turns).toEqual([{ turnNumber: 1, startIndex: 0, endIndex: 3 }]);
  });
});

describe("buildToolPairs", () => {
  it("links assistant tool_use to the next user tool_result", () => {
    const records = [
      rec({ type: "user" }),
      rec({ type: "assistant", toolUseIds: ["toolu_a", "toolu_b"] }),
      rec({ type: "user", toolResultIds: ["toolu_a"] }),
      rec({ type: "user", toolResultIds: ["toolu_b"] }),
    ].map((r, i) => ({ ...r, index: i }));

    expect(buildToolPairs(records)).toEqual([
      { assistantIndex: 1, userIndex: 2, toolUseId: "toolu_a" },
      { assistantIndex: 1, userIndex: 3, toolUseId: "toolu_b" },
    ]);
  });
});

describe("buildSidechainSpans", () => {
  it("groups contiguous sidechain records into half-open spans", () => {
    const records = [
      rec({ type: "user" }),
      rec({ type: "assistant", isSidechain: true }),
      rec({ type: "user", isSidechain: true }),
      rec({ type: "assistant" }),
    ].map((r, i) => ({ ...r, index: i }));

    expect(buildSidechainSpans(records)).toEqual([
      { startIndex: 1, endIndex: 3 },
    ]);
  });

  it("closes a trailing sidechain span at records.length", () => {
    const records = [
      rec({ type: "user" }),
      rec({ type: "assistant", isSidechain: true }),
    ].map((r, i) => ({ ...r, index: i }));

    expect(buildSidechainSpans(records)).toEqual([
      { startIndex: 1, endIndex: 2 },
    ]);
  });
});
