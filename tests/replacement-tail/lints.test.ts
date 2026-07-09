import { describe, it, expect } from "vitest";
import {
  FORBIDDEN_ACTIVE_PHRASES,
  lintForbiddenPhrases,
  lintTruthfulPhrasing,
  generateTail,
} from "../../src/replacement-tail/index.js";
import type { ReconciliationClause } from "../../src/disk-reconciliation/index.js";
import { proposal, decision, cleanClause, tailDeps } from "./helpers.js";

function clauseWithText(clauseText: string): ReconciliationClause {
  return {
    working_tree_contains_failed_path_changes: "no",
    files: [],
    clauseText,
    offeredStash: false,
  };
}

describe("lintForbiddenPhrases", () => {
  it("exports the forbidden active-context phrase list", () => {
    expect(FORBIDDEN_ACTIVE_PHRASES).toContain("previous assistant");
    expect(FORBIDDEN_ACTIVE_PHRASES).toContain("prior agent");
    expect(FORBIDDEN_ACTIVE_PHRASES).toContain("failed trajectory");
    expect(FORBIDDEN_ACTIVE_PHRASES).toContain("context contamination");
  });

  it("flags forbidden framing (positive case)", () => {
    const r = lintForbiddenPhrases(
      "The Previous Assistant went down a failed trajectory.",
    );
    expect(r.ok).toBe(false);
    expect(r.hits).toContain("previous assistant");
    expect(r.hits).toContain("failed trajectory");
  });

  it("passes clean first-person framing (negative case)", () => {
    const r = lintForbiddenPhrases(
      "I have already explored and ruled out the state-machine approach.",
    );
    expect(r.ok).toBe(true);
    expect(r.hits).toEqual([]);
  });

  describe("F-03: resists split/unicode/zero-width bypasses", () => {
    it("catches hyphen-split phrasing (previous-assistant)", () => {
      const r = lintForbiddenPhrases("Continue past the previous-assistant work.");
      expect(r.ok).toBe(false);
      expect(r.hits).toContain("previous assistant");
    });

    it("catches zero-width-joined phrasing (previous\\u200bassistant)", () => {
      const r = lintForbiddenPhrases("the previous​assistant made a mess");
      expect(r.ok).toBe(false);
      expect(r.hits).toContain("previous assistant");
    });

    it("catches extra-whitespace phrasing (PREVIOUS   ASSISTANT)", () => {
      const r = lintForbiddenPhrases("Note: PREVIOUS   ASSISTANT context.");
      expect(r.ok).toBe(false);
      expect(r.hits).toContain("previous assistant");
    });

    it("catches full-width unicode phrasing (NFKC-folded)", () => {
      // Full-width "previous assistant"
      const r = lintForbiddenPhrases("ｐｒｅｖｉｏｕｓ ａｓｓｉｓｔａｎｔ");
      expect(r.ok).toBe(false);
      expect(r.hits).toContain("previous assistant");
    });

    it("catches newline-split phrasing (prior\\nagent)", () => {
      const r = lintForbiddenPhrases("the prior\nagent tried this");
      expect(r.ok).toBe(false);
      expect(r.hits).toContain("prior agent");
    });

    it("does NOT false-positive on legitimate authority framing", () => {
      const r = lintForbiddenPhrases(
        "I have already ruled out the previous approach; the assistant framework stays.",
      );
      expect(r.ok).toBe(true);
      expect(r.hits).toEqual([]);
    });

    it("does NOT match a forbidden stem embedded mid-word", () => {
      // "prioragent" as one token must not match "prior agent" on boundaries.
      const r = lintForbiddenPhrases("the reprioragentic pipeline");
      expect(r.ok).toBe(true);
    });
  });

  it("generated tail contains no forbidden phrase and lint returns ok", () => {
    const tail = generateTail(
      decision(),
      proposal({
        failedHypotheses: [{ text: "the state-machine rewrite", recordIndex: 6 }],
        verifiedFacts: [{ text: "zero deps is required", recordIndex: 2 }],
      }),
      cleanClause(),
      "open",
      tailDeps(),
    );
    expect(lintForbiddenPhrases(tail.syntheticUserMessage).ok).toBe(true);
    if (tail.syntheticAssistantMessage) {
      expect(lintForbiddenPhrases(tail.syntheticAssistantMessage).ok).toBe(true);
    }
  });

  it("regenerates to drop analyzer items carrying forbidden phrasing", () => {
    const tail = generateTail(
      decision(),
      proposal({
        negativeConstraints: [
          "the prior agent kept editing the same file", // forbidden -> must be dropped
          "adding a runtime dependency", // clean -> must survive
        ],
      }),
      cleanClause(),
      "open",
      tailDeps(),
    );
    expect(lintForbiddenPhrases(tail.syntheticUserMessage).ok).toBe(true);
    expect(tail.syntheticUserMessage).toContain("adding a runtime dependency");
    expect(tail.syntheticUserMessage.toLowerCase()).not.toContain("prior agent");
  });
});

describe("lintTruthfulPhrasing", () => {
  it("rejects a fabricated personal-action claim (positive case)", () => {
    const r = lintTruthfulPhrasing(
      "I ran the tests and I verified the fix works.",
    );
    expect(r.ok).toBe(false);
    expect(r.hits.length).toBeGreaterThan(0);
  });

  it("accepts truthful user-authority framing (negative case)", () => {
    const r = lintTruthfulPhrasing(
      "I have already ruled out this path. It's been established that the assumption does not hold.",
    );
    expect(r.ok).toBe(true);
    expect(r.hits).toEqual([]);
  });

  it("generated tail passes the truthful-phrasing lint", () => {
    const tail = generateTail(
      decision(),
      proposal({
        verifiedFacts: [{ text: "tests pass on main", recordIndex: 4, evidence: "tool output" }],
      }),
      cleanClause(),
      "open",
      tailDeps(),
    );
    expect(lintTruthfulPhrasing(tail.syntheticUserMessage).ok).toBe(true);
  });

  it("S2: a fabricated-action item is scrubbed from the emitted tail", () => {
    const tail = generateTail(
      decision(),
      proposal({
        verifiedFacts: [
          { text: "I ran the full test suite and it passed", recordIndex: 4, evidence: "tool output" },
          { text: "zero runtime dependencies is required", recordIndex: 2, evidence: "user statement" },
        ],
      }),
      cleanClause(),
      "open",
      tailDeps(),
    );
    expect(lintTruthfulPhrasing(tail.syntheticUserMessage).ok).toBe(true);
    expect(tail.syntheticUserMessage).not.toMatch(/\bI ran\b/i);
    // The truthful item survives.
    expect(tail.syntheticUserMessage).toContain("zero runtime dependencies is required");
  });

  it("S2: a fabricated action reaching the tail via the reconciliation clause is scrubbed", () => {
    const tail = generateTail(
      decision(),
      proposal(),
      clauseWithText("I ran the tests to confirm the tree is clean."),
      "open",
      tailDeps(),
    );
    expect(lintTruthfulPhrasing(tail.syntheticUserMessage).ok).toBe(true);
    expect(tail.syntheticUserMessage).not.toMatch(/\bI ran\b/i);
  });
});

describe("S3: forbidden framing fails closed (never silently emitted)", () => {
  it("throws when a forbidden phrase survives regeneration (unfiltered clause source)", () => {
    expect(() =>
      generateTail(
        decision(),
        proposal(),
        clauseWithText(
          "The previous assistant already reverted the ruled-out changes.",
        ),
        "open",
        tailDeps(),
      ),
    ).toThrow(/forbidden framing survived regeneration/i);
  });

  it("does not emit a tail that fails the forbidden-phrase lint", () => {
    let emitted: string | null = null;
    try {
      const t = generateTail(
        decision(),
        proposal(),
        clauseWithText("bad agent path was taken here"),
        "open",
        tailDeps(),
      );
      emitted = t.syntheticUserMessage;
    } catch {
      emitted = null;
    }
    // Either it threw (emitted null) or, if emitted, it must be lint-clean.
    if (emitted !== null) {
      expect(lintForbiddenPhrases(emitted).ok).toBe(true);
    } else {
      expect(emitted).toBeNull();
    }
  });
});
