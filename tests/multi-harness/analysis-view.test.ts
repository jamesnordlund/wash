import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  analyzeHeuristically,
  type AnalysisRecord,
  type AnalysisView,
} from "../../src/analyzer/index.js";
import { detectSignals } from "../../src/analyzer/signals.js";
import { computeSuggestion } from "../../src/analyzer/suggestion.js";
import { scoreSuggestedCut } from "../../src/evaluation/suggestions.js";
import { scoreBoundary, selectReviewedBoundary } from "../../src/boundary-detector/index.js";
import { redactSecrets } from "../../src/core/index.js";
import { silentLogger } from "../fixtures/load.js";

const confirmation = "Confirmed: use the existing parser";

function nativeRecord(index: number, role: AnalysisRecord["role"], text: string): AnalysisRecord {
  return {
    index,
    role,
    text,
    evidenceSha256: createHash("sha256").update(`fixture-entry-${index}\0${text}`).digest("hex"),
  };
}

const view: AnalysisView = {
  records: [
    nativeRecord(0, "user", "Keep the existing parser.ts."),
    nativeRecord(1, "assistant", "The parser accepts the fixture."),
    nativeRecord(2, "assistant", "We should rewrite the parser from scratch."),
    nativeRecord(3, "tool", `Error: ${confirmation}`),
    nativeRecord(4, "assistant", "My mistake; retrying."),
    nativeRecord(5, "tool", "Error: fixture mismatch."),
    nativeRecord(6, "user", "No, that is wrong. Keep the parser."),
    nativeRecord(7, "context", "Compaction of the later exchange."),
    nativeRecord(8, "user", "/wash"),
  ],
  legalCuts: [
    { index: 8, id: "invocation" },
    { index: 5, id: "closed-tool-pair" },
    { index: 1, id: "retained-entry" },
  ],
  logicalTurns: [
    { turnNumber: 1, startIndex: 0, endIndex: 1 },
    { turnNumber: 2, startIndex: 2, endIndex: 7 },
    { turnNumber: 3, startIndex: 8, endIndex: 8 },
  ],
  compactionIndices: [7],
  washInvocationIndex: 8,
};

const deps = { logger: silentLogger };

// Native entries have no parsed Claude object, raw lines, or Claude tool IDs.
describe("shared policy on a native analysis view", () => {
  it("scores contamination and selects only adapter cuts before the invocation", () => {
    const proposal = analyzeHeuristically(view.records, {});
    expect(proposal.boundaryCandidates[0]?.evidence).toContain("repeated-failed-loop at record 2");
    const decision = scoreBoundary(proposal, view, { hints: {}, strategy: "default" }, deps);
    expect(decision.preserve_through.message_index).toBe(1);
    expect(
      view.legalCuts.find((cut) => cut.index === decision.preserve_through.message_index)?.id,
    ).toBe("retained-entry");
    expect(decision.compaction_flag?.record_index).toBe(7);
    const reviewed = selectReviewedBoundary(decision, "conservative", view);
    expect(reviewed.preserve_through.message_index).toBe(5);
    expect(() =>
      selectReviewedBoundary(
        {
          ...decision,
          alternatives: [
            {
              boundary_id: "conservative",
              description: "bad cut",
              tradeoff: "unsafe",
              preserve_through_index: 8,
            },
          ],
        },
        "conservative",
        view,
      ),
    ).toThrow(/not a legal cut/);
  });

  it("scores the first record omitted by the selected cut, not the provider onset turn", async () => {
    const source = {
      ...view,
      logicalTurns: [
        { turnNumber: 1, startIndex: 0, endIndex: 1 },
        { turnNumber: 2, startIndex: 2, endIndex: 5 },
        { turnNumber: 3, startIndex: 6, endIndex: 7 },
      ],
      legalCuts: [
        { index: 1, id: "retained-entry" },
        { index: 8, id: "invocation" },
      ],
    };
    const result = await computeSuggestion(
      source,
      {
        kind: "pi-model",
        provider: "synthetic",
        consent: async () => true,
        complete: async () => ({
          role: "assistant",
          stopReason: "stop",
          content: '{"outcome":"proposal","onset":6}',
        }),
      },
      { validateCut() {} },
    );
    expect(result).toMatchObject({
      outcome: "proposal",
      onset: 6,
      cut: { id: "retained-entry", index: 1 },
    });
    expect(
      scoreSuggestedCut(source, result, { acceptableCuts: ["unused"], firstOmittedTurns: [3, 3] }),
    ).toMatchObject({
      firstOmittedIndex: 2,
      omittedTurn: 2,
      acceptableCut: false,
      early: 1,
      late: 0,
    });
  });

  it("does not mistake native tool output for a user correction or endorsement", () => {
    const tool = {
      ...nativeRecord(2, "tool", "No, that is wrong. " + confirmation),
      confirmationText: confirmation,
    };
    const transcript = { ...view, records: [...view.records.slice(0, 2), tool] };
    expect(detectSignals(transcript.records)).toEqual([]);
    const proposal = analyzeHeuristically(transcript.records, {});
    expect(proposal.userInstructions.map(({ recordIndex }) => recordIndex)).toEqual([0]);
    expect(proposal.toolObservations[0]?.recordIndex).toBe(2);
    expect(proposal.resolutionEvidence.resolved).toBe(false);
    const user = nativeRecord(2, "user", confirmation);
    const confirmed = analyzeHeuristically([...transcript.records.slice(0, 2), user], {});
    expect(confirmed.resolutionEvidence.recordIndices).toEqual([2]);
  });

  it.each([
    "sk-ABCDEF0123456789abcdefXYZ",
    "ghp_0123456789abcdefghijABCDEFGHIJ0123",
    "Bearer abcDEF123.tokenXYZ_value",
    "a".repeat(60),
    "AKIAIOSFODNN7EXAMPLE",
    "password=hunter2secret",
  ])("masks secret-shaped text without changing surrounding prose (%#)", (token) => {
    expect(redactSecrets(`before ${token} after`)).toBe("before [redacted] after");
  });
});
