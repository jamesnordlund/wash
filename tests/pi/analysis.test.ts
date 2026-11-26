import { describe, expect, it, vi } from "vitest";
import { analyzePi, piAnalysisView, prefixAt } from "../../src/pi/analysis.js";
import { detectSignals } from "../../src/analyzer/signals.js";
import { previewPages } from "../../src/pi/command.js";
import type { PiEntry, PiSession, Snapshot } from "../../src/pi/session.js";
import { generateTail } from "../../src/replacement-tail/index.js";
import { cleanClause } from "../replacement-tail/helpers.js";

function sourceFixture(
  targetId = "u1",
  edited = "I confirm this is the successful direction: rewrite the parser",
  tool = { content: "Error from fixture", isError: false },
) {
  const entries: PiEntry[] = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      message: { role: "user", content: "Use the parser." },
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "Parser works." }] },
    },
    {
      id: "a2",
      parentId: "a1",
      type: "message",
      message: { role: "assistant", content: [{ type: "toolCall", id: "call-1" }] },
    },
    {
      id: "t1",
      parentId: "a2",
      type: "message",
      message: { role: "toolResult", toolCallId: "call-1", ...tool },
    },
    { id: "edit", parentId: "t1", type: "context_edit", targetId },
    {
      id: "bad",
      parentId: "edit",
      type: "message",
      message: { role: "assistant", content: "We should rewrite the parser from scratch." },
    },
    { id: "wash", parentId: "bad", type: "message", message: { role: "user", content: "/wash" } },
    { id: "later", parentId: "wash", type: "context_edit", targetId: "u1" },
  ];
  let leaf = "later";
  const source: PiSession = {
    getSessionDir: () => "/fixture",
    getSessionId: () => "fixture",
    getSessionFile: () => "/fixture/source.jsonl",
    getLeafId: () => leaf,
    getEntries: () => entries,
    createBranchedSession() {
      throw new Error("not used in analysis");
    },
    appendMessage() {
      throw new Error("not used in analysis");
    },
    branch(id: string) {
      leaf = id;
    },
    getBranch(id = leaf) {
      return entries.slice(0, entries.findIndex((entry) => entry.id === id) + 1);
    },
    buildSessionProjection() {
      const branch = this.getBranch();
      const hasEdit = branch.some(({ id }) => id === "edit");
      const projected = branch.map((entry) => ({
        sourceEntry: entry,
        messages: entry.message
          ? [
              entry.id === "u1" && leaf === "later"
                ? { ...entry.message, content: "POST_INVOCATION" }
                : entry.id === targetId && hasEdit
                  ? { ...entry.message, content: edited }
                  : entry.message,
            ]
          : [],
      }));
      return {
        entries: projected,
        messages: projected.flatMap(({ messages }) => messages),
        thinkingLevel: "off",
        model: null,
      };
    },
    buildSessionContext() {
      const { messages, thinkingLevel, model } = this.buildSessionProjection();
      return { messages, thinkingLevel, model };
    },
    getHeader() {
      return { cwd: "/fixture", version: 3 };
    },
  };
  return {
    source,
    sourceId: "fixture",
    revision: "fixture",
    leaf,
    dir: "/fixture",
    stage: "/stage",
    async assertFresh() {},
  } satisfies Snapshot;
}

const signal = new AbortController().signal;

describe("Pi analysis and review policy", () => {
  it("binds active native cut IDs and projects again at the chosen cut", () => {
    const snapshot = sourceFixture();
    const view = piAnalysisView(snapshot);
    expect(view.legalCuts.map(({ id }) => id)).toEqual(["u1", "a1", "t1", "edit", "bad"]);
    expect(view.records[0]?.confirmationText).toBeUndefined();
    expect(view.records[0]?.role).toBe("context");
    expect(JSON.stringify(view)).not.toContain("POST_INVOCATION");
    expect(prefixAt(snapshot, view, "a1").context.messages[0]?.content).toBe("Use the parser.");
    expect(() => prefixAt(snapshot, view, "a2")).toThrow(/not a legal/);
    expect(() => prefixAt(snapshot, view, "wash")).toThrow(/not a legal/);
  });

  it.each([
    ["t1", 3, "All tests passed."],
    ["a1", 1, "We should rewrite the tests from scratch."],
  ])("treats the projected replacement of %s as context, not evidence", async (id, index, text) => {
    const snapshot = sourceFixture(id, text);
    const view = piAnalysisView(snapshot);
    expect(view.records[index]).toMatchObject({ role: "context", text });
    expect(
      prefixAt(snapshot, view, "edit").context.messages.some(({ content }) => content === text),
    ).toBe(true);
    const { proposal } = await analyzePi(view, undefined, true, signal);
    expect(proposal.testResults).not.toContainEqual(
      expect.objectContaining({ recordIndex: index }),
    );
    const tail = generateTail(proposal, cleanClause(), "open", { transcript: view, tokenCap: 800 });
    expect(tail.claims.some((claim) => claim.text === text)).toBe(false);
  });

  it.each([true, false])(
    "honors native tool failure status %s despite success-looking output",
    async (isError) => {
      const content = "All tests passed.";
      const snapshot = sourceFixture(undefined, undefined, { content, isError });
      const view = piAnalysisView(snapshot);
      const { proposal } = await analyzePi(view, undefined, true, signal);
      expect(proposal.testResults).toEqual([
        { command: "test", recordIndex: 3, result: isError ? "fail" : "pass" },
      ]);
      const tail = generateTail(proposal, cleanClause(), "open", {
        transcript: view,
        tokenCap: 800,
      });
      expect(
        tail.claims.some(({ text, kind }) => text === content && kind === "verified-fact"),
      ).toBe(!isError);
      const result = view.records[3]!;
      const repeated = [...view.records, { ...result, index: view.records.length }];
      expect(detectSignals(repeated).some(({ kind }) => kind === "repeated-failed-loop")).toBe(
        isError,
      );
    },
  );

  it("classifies with a standalone, tool-free model request and keeps claims local", async () => {
    const view = piAnalysisView(
      sourceFixture(undefined, undefined, { content: "All tests passed.", isError: true }),
    );
    const complete = vi.fn().mockResolvedValue({
      role: "assistant",
      content: [{ type: "text", text: '{"onset":5}' }],
      stopReason: "stop",
    });
    const result = await analyzePi(view, complete, false, signal);
    expect(result.backend).toBe("pi-model");
    expect(result.proposal.boundaryCandidates[0]?.idealIndex).toBe(5);
    expect(result.proposal.verifiedFacts).toEqual([]);
    const context = complete.mock.calls[0]?.[0];
    expect(Object.keys(context).sort()).toEqual(["messages", "systemPrompt"]);
    expect(context.messages).toHaveLength(1);
    expect(JSON.parse(context.messages[0].content)).toContainEqual({
      index: 3,
      role: "tool",
      text: "All tests passed.",
      toolFailed: true,
    });
    expect(context.messages[0].content).not.toContain("POST_INVOCATION");
    expect(context.messages[0].content).not.toContain('"/wash"');
  });

  it.each(['{"onset":null}', '{"onset":99}', '{"onset":5,"verifiedFacts":[]}'])(
    "distinguishes clean and invalid output %s",
    async (content) => {
      const result = await analyzePi(
        piAnalysisView(sourceFixture()),
        async () => ({ role: "assistant", content, stopReason: "stop" }),
        false,
        signal,
      );
      if (content.includes("null")) {
        expect(result.backend).toBe("pi-model");
        expect(result.proposal.boundaryCandidates).toEqual([]);
      } else {
        expect(result.backend).toBe("heuristic");
        expect(result.fallback).toMatch(/invalid/);
      }
    },
  );

  it("paginates losslessly and refuses controls or clipped lines", () => {
    const message = Array.from({ length: 17 }, (_, i) => `Line ${i}  two spaces.`).join("\n");
    expect(previewPages(message, 80, 24).join("\n")).toBe(message);
    expect(() => previewPages("hidden\u001b[2J", 80, 24)).toThrow(/safely display/);
    expect(() => previewPages("long".repeat(100), 80, 24)).toThrow(/full Wash message/);
  });
});
