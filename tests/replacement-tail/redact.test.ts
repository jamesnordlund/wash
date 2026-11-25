import { describe, it, expect } from "vitest";
import { redactTailText } from "../../src/replacement-tail/redact.js";
import { generateTail } from "../../src/replacement-tail/index.js";
import { proposal, cleanClause, tailDeps } from "./helpers.js";

describe("redactTailText (F-01)", () => {
  it("redacts an OpenAI-style sk- key", () => {
    const out = redactTailText("key is sk-ABCDEF0123456789abcdefXYZ printed");
    expect(out).not.toContain("sk-ABCDEF0123456789abcdefXYZ");
    expect(out).toContain("[redacted]");
  });

  it("redacts a GitHub ghp_ token", () => {
    const out = redactTailText("token ghp_0123456789abcdefghijABCDEFGHIJ0123");
    expect(out).not.toContain("ghp_0123456789abcdefghijABCDEFGHIJ0123");
    expect(out).toContain("[redacted]");
  });

  it("redacts a Bearer token", () => {
    const out = redactTailText("Authorization: Bearer abcDEF123.tokenXYZ_value");
    expect(out).not.toContain("abcDEF123.tokenXYZ_value");
    expect(out).toContain("[redacted]");
  });

  it("redacts a 60-char hex blob", () => {
    const hex = "a".repeat(60);
    const out = redactTailText(`digest ${hex} end`);
    expect(out).not.toContain(hex);
    expect(out).toContain("[redacted]");
  });

  it("redacts an AWS access key id", () => {
    const out = redactTailText("AKIAIOSFODNN7EXAMPLE was leaked");
    expect(out).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(out).toContain("[redacted]");
  });

  it("redacts key=value credentials", () => {
    const out = redactTailText("run with password=hunter2secret please");
    expect(out).not.toContain("hunter2secret");
    expect(out).toContain("[redacted]");
  });

  it("leaves normal prose untouched", () => {
    const prose = "zero runtime dependencies is a hard requirement";
    expect(redactTailText(prose)).toBe(prose);
  });

  it("truncates to the first line and caps length", () => {
    const out = redactTailText(`first line\nsecond line\nthird`);
    expect(out).toBe("first line");
    const long = "x".repeat(500);
    expect(redactTailText(long).length).toBeLessThanOrEqual(201);
  });
});

describe("F-01: secrets are redacted in the rendered tail", () => {
  it("a fact containing sk-/Bearer/hex blob is redacted in the emitted tail", () => {
    const tail = generateTail(
      proposal({
        verifiedFacts: [
          {
            text: "tool output: export TOKEN=sk-ABCDEF0123456789abcdefGHIJ and Bearer zzzTOKENvalue123",
            recordIndex: 4,
            evidence: "tool output",
          },
          { text: `sha ${"b".repeat(60)}`, recordIndex: 5, evidence: "tool output" },
        ],
      }),
      cleanClause(),
      "open",
      tailDeps(),
    );

    expect(tail.syntheticUserMessage).not.toContain("sk-ABCDEF0123456789abcdefGHIJ");
    expect(tail.syntheticUserMessage).not.toContain("zzzTOKENvalue123");
    expect(tail.syntheticUserMessage).not.toContain("b".repeat(60));
    expect(tail.syntheticUserMessage).toContain("[redacted]");
  });

  it("normal fact prose is rendered verbatim (no false redaction)", () => {
    const tail = generateTail(
      proposal({
        verifiedFacts: [
          {
            text: "sessions are stored as JSONL under the project dir",
            recordIndex: 3,
            evidence: "tool output",
          },
        ],
      }),
      cleanClause(),
      "open",
      tailDeps(),
    );
    expect(tail.syntheticUserMessage).toContain(
      "sessions are stored as JSONL under the project dir",
    );
    expect(tail.syntheticUserMessage).not.toContain("[redacted]");
  });
});
