import { describe, expect, it, vi } from "vitest";
import { computeSuggestion, type ModelBackend } from "../../src/analyzer/suggestion.js";
import type { AnalysisView } from "../../src/analyzer/analysis-view.js";

function viewOf(length = 8): AnalysisView {
  return {
    records: Array.from({ length }, (_, index) => ({
      index,
      role: index % 2 === 0 ? "user" : "assistant",
      text: index === 0 ? "Use the 2024 ledger; token=fixtureSecret" : `Ledger row ${index}`,
      evidenceSha256: "fixture",
    })),
    legalCuts: [
      { index: 0, id: "last-native-safe" },
      { index: 5, id: "later-native" },
    ],
    logicalTurns: Array.from({ length: length / 2 }, (_, i) => ({
      turnNumber: i + 1,
      startIndex: i * 2,
      endIndex: i * 2 + 1,
    })),
    compactionIndices: [],
    washInvocationIndex: null,
  };
}

const response = (body: unknown) => ({
  role: "assistant",
  stopReason: "stop",
  content: JSON.stringify(body),
});
function backend(body: unknown) {
  return {
    kind: "pi-model" as const,
    provider: "synthetic-provider/model",
    consent: vi.fn<ModelBackend["consent"]>().mockResolvedValue(true),
    complete: vi.fn<ModelBackend["complete"]>().mockResolvedValue(response(body)),
  };
}
const validateCut = vi.fn<(id: string) => void>();

describe("development suggestion routing", () => {
  it("keeps signal-free offline and denied attempts provider-free", async () => {
    const view = viewOf();
    const model = backend({ outcome: "no-issue" });
    const offline = await computeSuggestion(view, { kind: "offline" }, { validateCut });
    expect(offline).toMatchObject({
      outcome: "inconclusive",
      backend: "offline",
      providerCalls: 0,
    });
    model.consent.mockResolvedValue(false);
    expect(await computeSuggestion(view, model, { validateCut })).toMatchObject({
      outcome: "inconclusive",
      reason: "consent-denied",
      backend: null,
      providerCalls: 0,
    });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("shares the exact redacted request with consent and snaps a signal-free onset", async () => {
    const model = backend({ outcome: "proposal", onset: 3 });
    const result = await computeSuggestion(viewOf(), model, { validateCut });
    expect(result).toMatchObject({
      outcome: "proposal",
      backend: "pi-model",
      cut: { id: "last-native-safe", index: 0 },
      onset: 3,
      renderedExcerpt: "",
    });
    expect(validateCut).toHaveBeenCalledWith("last-native-safe");
    expect(model.consent.mock.invocationCallOrder[0]).toBeLessThan(
      model.complete.mock.invocationCallOrder[0]!,
    );
    const request = model.complete.mock.calls[0]![0];
    expect(model.consent.mock.calls[0]![0]).toMatchObject({
      provider: model.provider,
      context: request,
    });
    expect(Object.keys(request).sort()).toEqual(["messages", "systemPrompt"]);
    expect(model.complete.mock.calls[0]![2]).toEqual({ maxOutputTokens: 128 });
    expect(request.messages[0].content).toContain("[redacted]");
    expect(request.messages[0].content).not.toContain("fixtureSecret");
  });

  it("prepares deterministic early, middle, and recent windows and abstains on a partial negative", async () => {
    const model = backend({ outcome: "no-issue" });
    const view = { ...viewOf(200), compactionIndices: [0, 199] };
    const result = await computeSuggestion(view, model, { validateCut });
    expect(result).toMatchObject({
      outcome: "inconclusive",
      reason: "partial-coverage",
      providerCalls: 1,
      scope: { totalRecords: 200, totalCompactions: 2, complete: false },
    });
    const request = model.complete.mock.calls[0]![0].messages[0].content;
    const payload = JSON.parse(request);
    expect(payload.windows[0][0]).toMatchObject({ index: 0, compaction: true });
    expect(
      payload.windows.flat().some(({ index }: { index: number }) => index >= 90 && index < 110),
    ).toBe(true);
    expect(payload.windows.at(-1).at(-1)).toMatchObject({ index: 199, compaction: true });
    expect(Buffer.byteLength(request)).toBeLessThan(12_000);
    await computeSuggestion(view, model, { validateCut });
    expect(model.complete.mock.calls[1]![0].messages[0].content).toBe(request);
  });

  it("does not guess onset at a sample edge or at an unsent record", async () => {
    const view = viewOf(200);
    const model = backend({ outcome: "proposal", onset: 3 });
    expect(await computeSuggestion(view, model, { validateCut })).toMatchObject({
      outcome: "proposal",
      onset: 3,
      scope: { complete: false },
    });
    model.complete.mockResolvedValue(response({ outcome: "proposal", onset: 194 }));
    expect(await computeSuggestion(view, model, { validateCut })).toMatchObject({
      outcome: "inconclusive",
      reason: "insufficient-onset-context",
    });
    model.complete.mockResolvedValue(response({ outcome: "proposal", onset: 12 }));
    expect(await computeSuggestion(view, model, { validateCut })).toMatchObject({
      outcome: "inconclusive",
      reason: "invalid-result",
    });
  });

  it("does not fall back on provider errors or send after in-flight consent is cancelled", async () => {
    const view = viewOf();
    const model = backend({ outcome: "proposal", onset: 3 });
    model.complete.mockRejectedValue(new Error("provider secret error details"));
    const error = await computeSuggestion(view, model, { validateCut });
    expect(error).toMatchObject({
      backend: "pi-model",
      outcome: "inconclusive",
      reason: "provider-error",
      providerCalls: 1,
    });
    expect(JSON.stringify(error)).not.toContain("provider secret error details");
    model.complete.mockClear();
    const controller = new AbortController();
    model.consent.mockImplementation(async () => {
      controller.abort();
      return true;
    });
    expect(
      await computeSuggestion(view, model, { validateCut, signal: controller.signal }),
    ).toMatchObject({
      backend: null,
      outcome: "inconclusive",
      reason: "cancelled",
      providerCalls: 0,
    });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("distinguishes fully scoped negatives from invalid output, timeout and native cut rejection", async () => {
    const source = viewOf();
    const view = {
      ...source,
      records: source.records.map((record) => ({ ...record, text: record.text.split(";")[0]! })),
    };
    const model = backend({ outcome: "no-issue" });
    expect((await computeSuggestion(view, model, { validateCut })).outcome).toBe("no-issue");
    model.complete.mockResolvedValue(
      response({ outcome: "proposal", onset: 3, instruction: "replace this" }),
    );
    expect(await computeSuggestion(view, model, { validateCut })).toMatchObject({
      outcome: "inconclusive",
      reason: "invalid-result",
      backend: "pi-model",
    });
    model.complete.mockImplementation(() => new Promise(() => {}));
    expect(await computeSuggestion(view, model, { validateCut, timeoutMs: 5 })).toMatchObject({
      outcome: "inconclusive",
      reason: "timeout",
      backend: "pi-model",
    });
    model.complete.mockResolvedValue(response({ outcome: "proposal", onset: 3 }));
    expect(
      await computeSuggestion(view, model, {
        validateCut: () => {
          throw new Error("native readback rejected");
        },
      }),
    ).toMatchObject({ outcome: "inconclusive", reason: "no-usable-cut" });
  });
});
