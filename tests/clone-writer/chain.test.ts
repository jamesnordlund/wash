import { describe, it, expect } from "vitest";
import { chainSyntheticRecords, rewriteSessionId } from "../../src/clone-writer/chain.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";
import { tail, fixedClock, seqUuidGen } from "./helpers.js";

const parserDeps = { logger: silentLogger };

describe("rewriteSessionId — byte-exact single-field rewrite", () => {
  it("rewrites only the sessionId token, preserving all other bytes", () => {
    const raw = '{"type":"user","sessionId":"old","message":{"content":"old is fine here"}}';
    expect(rewriteSessionId(raw, "old", "new")).toBe(
      '{"type":"user","sessionId":"new","message":{"content":"old is fine here"}}',
    );
  });

  it("is a no-op when the record has no sessionId", () => {
    const raw = '{"type":"mode","value":"x"}';
    expect(rewriteSessionId(raw, null, "new")).toBe(raw);
  });
});

describe("chainSyntheticRecords — parent chain integrity", () => {
  it("chains user->assistant->last-prompt with fresh sequential UUIDs", () => {
    const transcript = parseJsonl(loadFixture("crlf-utf8.jsonl"), parserDeps);
    const result = chainSyntheticRecords(
      transcript,
      1,
      tail(),
      "new-sess",
      seqUuidGen(),
      fixedClock(),
    );

    // First synthetic parent == last preserved uuid.
    const firstSynthetic = JSON.parse(result.synthetic[0].raw);
    expect(firstSynthetic.parentUuid).toBe(transcript.records[1].uuid);
    expect(firstSynthetic.uuid).toBe("u-0");

    // Assistant chains to the user.
    const asst = JSON.parse(result.synthetic[1].raw);
    expect(asst.parentUuid).toBe("u-0");
    expect(asst.uuid).toBe("u-1");

    // Fresh last-prompt points at the final synthetic uuid.
    const lastPrompt = JSON.parse(result.synthetic[2].raw);
    expect(lastPrompt.type).toBe("last-prompt");
    expect(lastPrompt.leafUuid).toBe("u-1");
    expect(result.finalLeafUuid).toBe("u-1");

    // Every synthetic record carries the new sessionId.
    for (const s of result.synthetic) {
      expect(JSON.parse(s.raw).sessionId).toBe("new-sess");
    }
  });

  it("omits the assistant record when the tail has none (single synthetic message)", () => {
    const transcript = parseJsonl(loadFixture("crlf-utf8.jsonl"), parserDeps);
    const result = chainSyntheticRecords(
      transcript,
      1,
      tail({ syntheticAssistantMessage: null }),
      "new-sess",
      seqUuidGen(),
      fixedClock(),
    );

    const messages = result.synthetic.filter(
      (s) => JSON.parse(s.raw).type === "user",
    );
    expect(messages.length).toBe(1);
    expect(result.finalLeafUuid).toBe("u-0");
  });

  it("preserves prefix bytes except the sessionId rewrite", () => {
    const transcript = parseJsonl(loadFixture("crlf-utf8.jsonl"), parserDeps);
    const result = chainSyntheticRecords(
      transcript,
      1,
      tail(),
      "new-sess",
      seqUuidGen(),
      fixedClock(),
    );

    expect(result.preserved.length).toBe(2);
    for (let i = 0; i <= 1; i++) {
      const expected = transcript.records[i].raw
        .split('"sessionId":"sess-cr"')
        .join('"sessionId":"new-sess"');
      expect(result.preserved[i].raw).toBe(expected);
    }
  });
});
