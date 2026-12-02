import { describe, expect, it, vi } from "vitest";
import { analyzePi, piAnalysisView, prefixAt } from "../../src/pi/analysis.js";
import { detectSignals } from "../../src/analyzer/signals.js";
import { layoutRows, previewPages } from "../../src/pi/command.js";
import { legalCuts, textOf } from "../../src/pi/native-context.js";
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
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "Parser works." }],
      },
    },
    {
      id: "a2",
      parentId: "a1",
      type: "message",
      message: {
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "call-1", name: "read" }],
      },
    },
    {
      id: "t1",
      parentId: "a2",
      type: "message",
      message: { role: "toolResult", toolCallId: "call-1", toolName: "read", ...tool },
    },
    { id: "edit", parentId: "t1", type: "context_edit", targetId },
    {
      id: "bad",
      parentId: "edit",
      type: "message",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "We should rewrite the parser from scratch." }],
      },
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
                  ? {
                      ...entry.message,
                      content:
                        entry.message.role === "assistant"
                          ? [{ type: "text", text: edited }]
                          : edited,
                    }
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
  } satisfies Snapshot;
}

const signal = new AbortController().signal;

describe("Pi analysis and review policy", () => {
  it("binds active native cut IDs and projects again at the chosen cut", () => {
    const snapshot = sourceFixture();
    const view = piAnalysisView(snapshot);
    expect(view.legalCuts.map(({ id }) => id)).toEqual(["u1", "a1", "t1", "edit", "bad"]);
    expect(view.records[0]?.confirmationText).toBeUndefined();
    expect(view.records[0]).toMatchObject({ role: "context", projectionGap: true });
    expect(view.records[0]?.directText).toBeUndefined();
    expect(view.records[3]).toMatchObject({ directText: "Error from fixture", toolFailed: false });
    expect(view.records[2]).toMatchObject({ projectionGap: true });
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
    expect(view.records[index]).toMatchObject({ role: "context", text, projectionGap: true });
    expect(view.records[index]?.directText).toBeUndefined();
    expect(
      prefixAt(snapshot, view, "edit").context.messages.some(
        ({ content }) => textOf(content) === text,
      ),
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

  it("accepts complete no-tool and closed multi-call tool-use assistant states", () => {
    const snapshot = sourceFixture();
    const branch = snapshot.source.getBranch("t1");
    expect(legalCuts(branch).map(({ id }) => id)).toEqual(["u1", "a1", "t1"]);
    expect(
      prefixAt(snapshot, { legalCuts: legalCuts(branch) }, "a1").context.messages,
    ).toHaveLength(2);
    expect(
      prefixAt(snapshot, { legalCuts: legalCuts(branch) }, "t1").context.messages,
    ).toHaveLength(4);

    const call = {
      ...branch[2]!,
      message: {
        ...branch[2]!.message!,
        content: [
          { type: "toolCall", id: "call-1", name: "read" },
          { type: "toolCall", id: "call-2", name: "read" },
        ],
      },
    };
    const firstResult = { ...branch[3]!, parentId: call.id };
    const secondResult = {
      ...branch[3]!,
      id: "t2",
      parentId: firstResult.id,
      message: { ...branch[3]!.message!, toolCallId: "call-2" },
    };
    expect(legalCuts([branch[0]!, branch[1]!, call, firstResult, secondResult])).toEqual([
      { index: 0, id: "u1" },
      { index: 1, id: "a1" },
      { index: 4, id: "t2" },
    ]);
  });

  it.each([
    ["non-array content", { content: "Parser works.", stopReason: "stop" }],
    ["missing stop reason", { stopReason: undefined }],
    ["unknown stop reason", { stopReason: "unknown" }],
    ["pending", { stopReason: "pending" }],
    ["length", { stopReason: "length" }],
    ["error", { stopReason: "error" }],
    ["aborted", { stopReason: "aborted" }],
    ["deferred", { stopReason: "deferred" }],
    ["toolUse without a call", { stopReason: "toolUse" }],
  ])("rejects no-tool assistant state with %s in raw and effective context", (_kind, patch) => {
    const snapshot = sourceFixture();
    const branch = snapshot.source.getBranch("t1");
    const bad = branch.map((entry, index) =>
      index === 1 ? { ...entry, message: { ...entry.message!, ...patch } } : entry,
    );
    expect(legalCuts(bad).map(({ id }) => id)).toEqual(["u1"]);

    const native = snapshot.source.buildSessionContext.bind(snapshot.source);
    snapshot.source.buildSessionContext = () => {
      const context = native();
      return {
        ...context,
        messages: context.messages.map((message, index) =>
          index === 1 ? { ...message, ...patch } : message,
        ),
      };
    };
    expect(() => prefixAt(snapshot, { legalCuts: legalCuts(branch) }, "a1")).toThrow(
      /incomplete tool pair/,
    );
    expect(snapshot.source.getLeafId()).toBe(snapshot.leaf);
  });

  it.each([
    ["result ID", 3, { toolCallId: "wrong" }],
    ["tool name", 3, { toolName: "wrong" }],
    ["missing result status", 3, { isError: undefined }],
    ["stop with a call", 2, { stopReason: "stop" }],
    ["errored call", 2, { stopReason: "error" }],
    ["aborted call", 2, { stopReason: "aborted" }],
    ["empty call ID", 2, { content: [{ type: "toolCall", id: "", name: "read" }] }],
    ["empty call name", 2, { content: [{ type: "toolCall", id: "call-1", name: "" }] }],
    [
      "duplicate call ID",
      2,
      {
        content: [
          { type: "toolCall", id: "call-1", name: "read" },
          { type: "toolCall", id: "call-1", name: "read" },
        ],
      },
    ],
  ])(
    "rejects a non-native pair with %s in both raw and effective context",
    (_kind, index, patch) => {
      const snapshot = sourceFixture();
      const branch = snapshot.source.getBranch("edit");
      const bad = branch.map((entry, i) =>
        i === index ? { ...entry, message: { ...entry.message!, ...patch } } : entry,
      );
      expect(legalCuts(bad).map(({ id }) => id)).toEqual(["u1", "a1"]);
      const native = snapshot.source.buildSessionContext.bind(snapshot.source);
      snapshot.source.buildSessionContext = () => {
        const context = native();
        return {
          ...context,
          messages: context.messages.map((m, i) => (i === index ? { ...m, ...patch } : m)),
        };
      };
      expect(() => prefixAt(snapshot, { legalCuts: legalCuts(branch) }, "edit")).toThrow(
        /incomplete tool pair/,
      );
      expect(snapshot.source.getLeafId()).toBe(snapshot.leaf);
    },
  );

  it("rejects reuse of a native call ID after a previously matched result", () => {
    const branch = sourceFixture().source.getBranch("t1");
    const call = { ...branch[2]!, id: "repeated-call", parentId: "t1" };
    const result = { ...branch[3]!, id: "repeated-result", parentId: call.id };
    expect(legalCuts([...branch, call, result]).map(({ id }) => id)).toEqual(["u1", "a1", "t1"]);
  });

  it("wraps across pages without splitting graphemes or losing source ranges", () => {
    const segmenter = new Intl.Segmenter();
    const width = (text: string) =>
      [...segmenter.segment(text)].reduce(
        (cells, { segment }) => cells + (segment === "水" ? 2 : 1),
        0,
      );
    const viewport = { columns: 80, rows: 24 };
    const text = `"${"a".repeat(271)}"\n"${"é水".repeat(400)}  "\n""`;
    const rows = layoutRows(text, 80, width, " ↩");
    const pages = previewPages(text, viewport, width);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]?.at(-1)).toMatch(/ ↩$/);
    expect(pages.flat()).toEqual(rows.map((row) => row.text));
    expect(rows.every((row) => width(row.text) <= 80)).toBe(true);
    const restored = rows.map((row) => text.slice(row.start, row.end) + (row.softWrap ? "" : "\n"));
    expect(restored.join("").slice(0, -1)).toBe(text);
    expect(rows.some((row) => row.text.startsWith("\u0301"))).toBe(false);
    expect(() => previewPages("hidden\u001b[2J", viewport, width)).toThrow(/safely display/);
    expect(() => previewPages(text, { ...viewport, rows: 20 }, width)).toThrow(/Expand/);
  });
});
