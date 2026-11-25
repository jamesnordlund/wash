import { describe, it, expect } from "vitest";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const deps = { logger: silentLogger };

describe("parseJsonl — multi-type classification", () => {
  it("classifies user/assistant/tool/meta records correctly", () => {
    const text = [
      JSON.stringify({
        type: "user",
        uuid: "a",
        parentUuid: null,
        sessionId: "s",
        message: { role: "user", content: "hi" },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "b",
        parentUuid: "a",
        sessionId: "s",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_1", name: "Bash" }],
        },
      }),
      JSON.stringify({
        type: "user",
        uuid: "c",
        parentUuid: "b",
        sessionId: "s",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }],
        },
      }),
      JSON.stringify({ type: "file-history-snapshot", uuid: "d", sessionId: "s", messageId: "b" }),
    ].join("\n");

    const t = parseJsonl(text, deps);
    expect(t.records.map((r) => r.type)).toEqual([
      "user",
      "assistant",
      "user",
      "file-history-snapshot",
    ]);
    expect(t.records[0].isMessage).toBe(true);
    expect(t.records[3].isMeta).toBe(true);
    expect(t.records[1].toolUseIds).toEqual(["toolu_1"]);
    expect(t.records[2].toolResultIds).toEqual(["toolu_1"]);
    expect(t.toolPairs).toEqual([{ assistantIndex: 1, userIndex: 2, toolUseId: "toolu_1" }]);
    expect(t.schemaFingerprint.observed_record_types).toContain("assistant");
    expect(t.schemaFingerprint.observed_record_types).toContain("file-history-snapshot");
  });

  it("captures cli_version from the first record carrying version", () => {
    const text = [
      JSON.stringify({ type: "mode", sessionId: "s" }),
      JSON.stringify({
        type: "user",
        uuid: "a",
        sessionId: "s",
        version: "9.9.9",
        message: { role: "user", content: "hi" },
      }),
    ].join("\n");
    const t = parseJsonl(text, deps);
    expect(t.schemaFingerprint.cli_version).toBe("9.9.9");
  });

  it("retains an unknown field on a known record via raw byte round-trip", () => {
    const line = JSON.stringify({
      type: "user",
      uuid: "a",
      sessionId: "s",
      brandNewField: { nested: [1, 2, 3] },
      message: { role: "user", content: "hi" },
    });
    const t = parseJsonl(line, deps);
    expect(t.records[0].raw).toBe(line);
    expect(JSON.parse(t.records[0].raw)).toHaveProperty("brandNewField");
  });

  it("retains an unparseable line as parsed:null without throwing", () => {
    const text = [
      JSON.stringify({
        type: "user",
        uuid: "a",
        sessionId: "s",
        message: { role: "user", content: "hi" },
      }),
      "{ this is not valid json ]",
    ].join("\n");
    const t = parseJsonl(text, deps);
    expect(t.records).toHaveLength(2);
    expect(t.records[1].parsed).toBeNull();
    expect(t.records[1].type).toBe("unknown");
    expect(t.records[1].raw).toBe("{ this is not valid json ]");
  });

  it("ignores a trailing newline (no empty final record)", () => {
    const text =
      JSON.stringify({
        type: "user",
        uuid: "a",
        sessionId: "s",
        message: { role: "user", content: "hi" },
      }) + "\n";
    const t = parseJsonl(text, deps);
    expect(t.records).toHaveLength(1);
  });
});

describe("parseJsonl — CRLF + multibyte retention", () => {
  it("preserves CRLF and multibyte UTF-8 in raw byte-for-byte", () => {
    const t = parseJsonl(loadFixture("crlf-utf8.jsonl"), deps);
    expect(t.records[0].raw.endsWith("\r")).toBe(true);
    expect(t.records[0].raw).toContain("Café");
    expect(t.records[0].raw).toContain("🚀");
    expect(t.records[1].parsed).not.toBeNull();
  });
});

describe("parseJsonl — /wash invocation detection", () => {
  it("sets washInvocationIndex at the start of the trailing /wash cluster", () => {
    const t = parseJsonl(loadFixture("wash-invocation-tail.jsonl"), deps);
    expect(t.washInvocationIndex).toBe(3);
    expect(t.records[3].raw).toContain("/wash");
    expect(t.records[4].isSlashCommandActivity).toBe(true);
  });
});
