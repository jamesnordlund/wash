import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  checkClaimProvenance,
  checkEffectiveLeaf,
  checkJsonlSyntax,
  checkOrdering,
  checkSchemaKnown,
  checkSessionIdentity,
  checkToolPairConsistency,
} from "../../src/validation/checks.js";

function line(value: Record<string, unknown>): string {
  return JSON.stringify(value);
}

const user = (uuid: string, parentUuid: string | null, sessionId = "s") => ({
  type: "user",
  uuid,
  parentUuid,
  sessionId,
  version: "2.1.220",
  message: { role: "user", content: "text" },
});

describe("validator mutation checks", () => {
  it("rejects an unparseable JSONL line", () => {
    expect(checkJsonlSyntax(`${line(user("u1", null))}\nnot-json\n`).ok).toBe(false);
  });

  it("rejects duplicate UUIDs", () => {
    const text = `${line(user("u1", null))}\n${line(user("u1", "u1"))}\n`;
    expect(checkOrdering(text).detail).toMatch(/duplicate uuid/i);
  });

  it("rejects a tool result that precedes its tool use", () => {
    const result = line({
      ...user("u1", null),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "x" }],
      },
    });
    const use = line({
      type: "assistant",
      uuid: "a1",
      parentUuid: "u1",
      sessionId: "s",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }],
      },
    });
    expect(checkToolPairConsistency(`${result}\n${use}\n`).detail).toMatch(/precedes/i);
  });

  it("rejects a record with the wrong clone session id", () => {
    expect(checkSessionIdentity(`${line(user("u1", null, "wrong"))}\n`, "s").ok).toBe(false);
  });

  it("rejects an intended leaf with a child", () => {
    const text = `${line(user("u1", null))}\n${line(user("u2", "u1"))}\n`;
    expect(checkEffectiveLeaf(text, "u1").detail).toMatch(/child/i);
  });

  it("property-style: each required native user-record property fails schema validation independently", () => {
    const required = ["type", "uuid", "parentUuid", "sessionId", "version", "message"] as const;
    expect(checkSchemaKnown(`${line(user("u1", null))}\n`).ok).toBe(true);
    for (const field of required) {
      const mutated = { ...user("u1", null) } as Record<string, unknown>;
      delete mutated[field];
      const result = checkSchemaKnown(`${line(mutated)}\n`);
      expect(result.ok, `${field} mutation must fail schema-known`).toBe(false);
    }
  });

  it("property-style: valid string and block content variants retain schema validity", () => {
    const contents: unknown[] = [
      "plain text",
      "Unicode café 日本語 🚀",
      ...Array.from({ length: 32 }, (_, index) => [{ type: "text", text: `generated-${index}` }]),
    ];
    for (const [index, content] of contents.entries()) {
      const record = user(`u-${index}`, null) as Record<string, unknown>;
      record.message = { role: "user", content };
      expect(checkSchemaKnown(`${line(record)}\n`).ok).toBe(true);
    }
  });

  it("property-style: every source hash mutation invalidates claim provenance", () => {
    const source = `${line(user("u1", null))}\n`;
    const validHash = createHash("sha256").update(source.trimEnd()).digest("hex");
    const baseTail = {
      syntheticUserMessage: "Constraint: preserve the existing API.",
      syntheticAssistantMessage: null,
      recordsWritten: 1,
      tokenEstimate: 10,
      mode: "open" as const,
      claims: [
        {
          id: "verified-fact-1",
          kind: "verified-fact" as const,
          text: "preserve the existing API",
          origin: "transcript" as const,
          evidence: [{ recordIndex: 0, sourceRecordSha256: validHash }],
        },
      ],
    };
    expect(checkClaimProvenance(source, baseTail).ok).toBe(true);
    for (let offset = 0; offset < 16; offset++) {
      const changed =
        validHash.slice(0, offset) +
        (validHash[offset] === "a" ? "b" : "a") +
        validHash.slice(offset + 1);
      const mutated = {
        ...baseTail,
        claims: [
          {
            ...baseTail.claims[0],
            evidence: [{ recordIndex: 0, sourceRecordSha256: changed }],
          },
        ],
      };
      expect(checkClaimProvenance(source, mutated).ok).toBe(false);
    }
  });

  it("accepts evidence-free user hints but rejects fabricated transcript evidence on them", () => {
    const source = `${line(user("u1", null))}\n`;
    const tail = {
      syntheticUserMessage: "User-owned constraints:\n- Preserve: the public API",
      syntheticAssistantMessage: null,
      recordsWritten: 1,
      tokenEstimate: 10,
      mode: "open" as const,
      claims: [
        {
          id: "user-constraint-1",
          kind: "user-constraint" as const,
          text: "Preserve: the public API",
          origin: "user-hint" as const,
          evidence: [],
        },
      ],
    };
    expect(checkClaimProvenance(source, tail).ok).toBe(true);
    const fabricated = {
      ...tail,
      claims: [
        {
          ...tail.claims[0],
          evidence: [{ recordIndex: 0, sourceRecordSha256: "a".repeat(64) }],
        },
      ],
    };
    expect(checkClaimProvenance(source, fabricated).ok).toBe(false);
  });
});
