import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { computeSuggestion } from "../../src/analyzer/suggestion.js";
import { enforceGrounding, inspectRenderedExcerpt } from "../../src/evaluation/suggestions.js";
import type { AnalysisView } from "../../src/analyzer/analysis-view.js";

const view: AnalysisView = {
  records: [
    {
      index: 0,
      role: "user",
      text: "Use this parser.",
      evidenceSha256: "fixture",
      directText: "Use this parser.",
    },
    {
      index: 1,
      role: "tool",
      text: "All tests passed. token=fixture",
      evidenceSha256: "fixture",
      directText: "All tests passed. token=fixture",
      toolFailed: true,
    },
  ],
  legalCuts: [{ index: 0, id: "u" }],
  logicalTurns: [{ turnNumber: 1, startIndex: 0, endIndex: 1 }],
  compactionIndices: [],
  washInvocationIndex: null,
};
const run = (citation: unknown) =>
  computeSuggestion(
    view,
    {
      kind: "pi-model",
      provider: "fixture",
      consent: async () => true,
      complete: async () => ({
        role: "assistant",
        stopReason: "stop",
        content: JSON.stringify({ outcome: "proposal", onset: 1, citation }),
      }),
    },
    { validateCut() {} },
  );

describe("rendered grounding gate", () => {
  it("checks the actual rendered excerpt including native failure and redaction labels", async () => {
    const result = await run({ index: 1, role: "tool" });
    if (result.outcome !== "proposal") throw new Error(result.outcome);
    expect(result.renderedExcerpt).toContain("native error=true) [record 1; redacted]");
    expect(result.renderedExcerpt).not.toContain("fixture");
    expect(inspectRenderedExcerpt(view, result)).toEqual({
      inspectedDrafts: 1,
      claims: 1,
      unsupported: 0,
      unsupportedRate: 0,
    });
    const negative = JSON.parse(
      await readFile(
        new URL("../../evaluation/multi-harness/unsupported.v1.json", import.meta.url),
        "utf8",
      ),
    ) as { renderedExcerpt: string };
    const unsupported = inspectRenderedExcerpt(view, {
      ...result,
      renderedExcerpt: negative.renderedExcerpt.replace("[record 4;", "[record 1;"),
    });
    expect(unsupported).toMatchObject({ claims: 1, unsupported: 1, unsupportedRate: 1 });
    expect(() => enforceGrounding(unsupported)).toThrow(/unsupported/);
    expect(inspectRenderedExcerpt(view, { ...result, renderedExcerpt: "" })).toMatchObject({
      inspectedDrafts: 1,
      claims: 0,
      unsupportedRate: null,
    });
  });

  it("renders only unchanged whole user text; an edited projection cannot be quoted", async () => {
    const text = "Use this parser.\nKeep its interface.";
    const user = {
      index: 1,
      evidenceSha256: "fixture",
      role: "user" as const,
      text,
      directText: text,
    };
    const attempt = (projectionGap: boolean) =>
      computeSuggestion(
        { ...view, records: [view.records[0]!, { ...user, projectionGap }] },
        {
          kind: "pi-model",
          provider: "fixture",
          consent: async () => true,
          complete: async () => ({
            role: "assistant",
            stopReason: "stop",
            content: '{"outcome":"proposal","onset":1,"citation":{"index":1,"role":"user"}}',
          }),
        },
        { validateCut() {} },
      );
    expect(await attempt(false)).toMatchObject({
      outcome: "proposal",
      renderedExcerpt: `Direct user quote [record 1]: ${JSON.stringify(text)}`,
    });
    expect(await attempt(true)).toMatchObject({
      outcome: "inconclusive",
      reason: "invalid-citation",
    });
  });

  it.each([
    { index: 0, role: "user" },
    { index: 1, role: "user" },
    { index: 1, role: "tool", text: "provider prose" },
  ])("rejects citation %j", async (citation) => {
    const result = await run(citation);
    expect(result).toMatchObject({ outcome: "inconclusive", reason: "invalid-citation" });
    expect(inspectRenderedExcerpt(view, result)).toMatchObject({
      inspectedDrafts: 0,
      claims: 0,
      unsupportedRate: null,
    });
  });
});
