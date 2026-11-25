import { describe, it, expect } from "vitest";
import { applyTailReview, generateTail } from "../../src/replacement-tail/index.js";
import { proposal, failedPathClause, tailDeps } from "./helpers.js";

function bigProposal() {
  const many = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => `${prefix} ${i} ${"x".repeat(40)}`);
  return proposal({
    failedHypotheses: many(10, "ruled-out hypothesis").map((text) => ({
      text,
      recordIndex: 6,
    })),
    negativeConstraints: many(10, "do not do"),
    verifiedFacts: many(10, "verified fact").map((text) => ({
      text,
      recordIndex: 2,
    })),
    openQuestions: many(10, "open question"),
  });
}

describe("token cap enforcement", () => {
  it("fits a very large tail within the cap", () => {
    const cap = 130;
    const tail = generateTail(
      bigProposal(),
      failedPathClause(["src/big.ts"]),
      "open",
      tailDeps(cap),
    );
    expect(tail.tokenEstimate).toBeLessThanOrEqual(cap);
  });

  it("preserves the skeleton, reconciliation clause, and next-action under cap", () => {
    const cap = 130;
    const tail = generateTail(
      bigProposal(),
      failedPathClause(["src/big.ts"]),
      "open",
      tailDeps(cap),
    );
    expect(tail.syntheticUserMessage).toContain(
      "I want to continue from the current valid project/session context",
    );
    // Reconciliation clause preserved (names the failed-path file).
    expect(tail.syntheticUserMessage).toContain("src/big.ts");
    // Next-action preserved.
    expect(tail.syntheticUserMessage).toContain("Please re-evaluate from this point");
  });

  it("accepts the exact minimum and rejects a cap one token smaller", () => {
    const clause = failedPathClause(["src/big.ts"]);
    const minimum = generateTail(proposal(), clause, "open", tailDeps());
    const build = (cap: number) => generateTail(bigProposal(), clause, "open", tailDeps(cap));
    const cap = minimum.tokenEstimate;
    expect(build(cap).syntheticUserMessage).toBe(minimum.syntheticUserMessage);
    expect(() => build(cap - 1)).toThrow(`minimum message exceeds token cap (${cap} > ${cap - 1})`);
  });

  it("fits whole entries and never backfills after a drop", () => {
    const build = (facts: string[], cap = 800) =>
      generateTail(
        proposal({ verifiedFacts: facts.map((text) => ({ text, recordIndex: 2 })) }),
        failedPathClause([]),
        "open",
        tailDeps(cap),
      );
    const cap = build(["visible fact"]).tokenEstimate;
    const tail = build(["visible fact", "hidden fact", "third fact", "section overflow"], cap);
    expect(tail.tokenEstimate).toBe(cap);
    expect(tail.claims.map(({ text }) => text)).toEqual(["visible fact"]);
    const approved = applyTailReview(tail, [{ claimId: tail.claims[0].id, text: null }], cap);
    expect(approved.claims).toEqual([]);
    expect(approved.syntheticUserMessage).toBe(build([]).syntheticUserMessage);
  });

  it("does not truncate a small tail", () => {
    const tail = generateTail(
      proposal({ verifiedFacts: [{ text: "a fact", recordIndex: 2 }] }),
      failedPathClause(["src/x.ts"]),
      "open",
      tailDeps(800),
    );
    expect(tail.syntheticUserMessage).toContain("a fact");
    expect(tail.tokenEstimate).toBeLessThanOrEqual(800);
  });
});
