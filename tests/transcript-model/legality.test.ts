import { describe, it, expect } from "vitest";
import {
  isLegalCutPoint,
  nearestLegalCutBefore,
} from "../../src/transcript-model/index.js";
import { rec, transcript } from "./fixtures.js";

describe("isLegalCutPoint", () => {
  it("condition 1: splitting a tool pair is illegal", () => {
    // 0 user, 1 assistant(tool_use), 2 user(tool_result), 3 assistant
    const t = transcript(
      [
        rec({ type: "user" }),
        rec({ type: "assistant", toolUseIds: ["toolu_1"] }),
        rec({ type: "user", toolResultIds: ["toolu_1"] }),
        rec({ type: "assistant" }),
      ],
      { toolPairs: [{ assistantIndex: 1, userIndex: 2, toolUseId: "toolu_1" }] },
    );
    // cut after index 1 splits the pair (assistant emitted tool_use, result at 2)
    expect(isLegalCutPoint(t, 1)).toBe(false);
    // cut after index 2 keeps the whole pair -> legal
    expect(isLegalCutPoint(t, 2)).toBe(true);
    // cut after index 0 (before the pair) -> legal
    expect(isLegalCutPoint(t, 0)).toBe(true);
  });

  it("condition 2: mid-sidechain is illegal", () => {
    const t = transcript(
      [
        rec({ type: "user" }),
        rec({ type: "assistant", isSidechain: true }),
        rec({ type: "user", isSidechain: true }),
        rec({ type: "assistant" }),
      ],
      { sidechainSpans: [{ startIndex: 1, endIndex: 3 }] },
    );
    expect(isLegalCutPoint(t, 1)).toBe(false);
    expect(isLegalCutPoint(t, 2)).toBe(false);
    // endIndex is exclusive: cut after index 3 is outside the span
    expect(isLegalCutPoint(t, 3)).toBe(true);
    expect(isLegalCutPoint(t, 0)).toBe(true);
  });

  it("condition 3: k >= washInvocationIndex is illegal", () => {
    const t = transcript(
      [
        rec({ type: "user" }),
        rec({ type: "assistant" }),
        rec({ type: "user" }),
        rec({ type: "assistant" }),
      ],
      { washInvocationIndex: 2 },
    );
    expect(isLegalCutPoint(t, 2)).toBe(false);
    expect(isLegalCutPoint(t, 3)).toBe(false);
    expect(isLegalCutPoint(t, 1)).toBe(true);
  });

  it("condition 4: a cut landing on a trailing meta record is illegal", () => {
    const t = transcript([
      rec({ type: "user" }),
      rec({ type: "assistant" }),
      rec({ type: "file-history-snapshot" }),
    ]);
    expect(isLegalCutPoint(t, 2)).toBe(false);
    expect(isLegalCutPoint(t, 1)).toBe(true);
  });

  it("out-of-range indices are illegal", () => {
    const t = transcript([rec({ type: "user" }), rec({ type: "assistant" })]);
    expect(isLegalCutPoint(t, -1)).toBe(false);
    expect(isLegalCutPoint(t, 2)).toBe(false);
  });
});

describe("nearestLegalCutBefore", () => {
  it("walks back off a trailing meta record", () => {
    const t = transcript([
      rec({ type: "user" }),
      rec({ type: "assistant" }),
      rec({ type: "file-history-snapshot" }),
    ]);
    expect(nearestLegalCutBefore(t, 2)).toBe(1);
  });

  it("never exceeds the ideal index", () => {
    // ideal is legal; result must equal ideal, not a later legal point
    const t = transcript([
      rec({ type: "user" }),
      rec({ type: "assistant" }),
      rec({ type: "user" }),
      rec({ type: "assistant" }),
    ]);
    expect(nearestLegalCutBefore(t, 1)).toBe(1);
    expect(nearestLegalCutBefore(t, 1)).toBeLessThanOrEqual(1);
  });

  it("snaps back past an illegal ideal that splits a tool pair", () => {
    const t = transcript(
      [
        rec({ type: "user" }),
        rec({ type: "assistant", toolUseIds: ["toolu_1"] }),
        rec({ type: "user", toolResultIds: ["toolu_1"] }),
      ],
      { toolPairs: [{ assistantIndex: 1, userIndex: 2, toolUseId: "toolu_1" }] },
    );
    // ideal 1 splits the pair -> snap back to 0 (never forward to 2)
    expect(nearestLegalCutBefore(t, 1)).toBe(0);
  });

  it("returns -1 when no legal cut exists at or before the ideal", () => {
    const t = transcript(
      [rec({ type: "user" }), rec({ type: "assistant" })],
      { washInvocationIndex: 0 },
    );
    expect(nearestLegalCutBefore(t, 1)).toBe(-1);
  });
});
