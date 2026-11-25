import { describe, it, expect } from "vitest";
import { applyTailReview, generateTail } from "../../src/replacement-tail/index.js";
import { proposal, failedPathClause, tailDeps } from "./helpers.js";

describe("generateTail — open mode", () => {
  const p = proposal({
    failedHypotheses: [{ text: "rewriting the parser as a state machine", recordIndex: 6 }],
    negativeConstraints: [
      "adding a new runtime dependency for tokenization",
      "changing the on-disk record schema",
    ],
    verifiedFacts: [
      {
        text: "the CLI must run with zero runtime dependencies",
        recordIndex: 2,
        evidence: "user statement",
      },
      {
        text: "sessions are stored as JSONL under the project dir",
        recordIndex: 3,
        evidence: "tool output",
      },
    ],
    openQuestions: ["should the boundary snap forward or backward on ties?"],
  });

  it("renders the failed path once and never fabricates actions", () => {
    const tail = generateTail(p, failedPathClause(["src/parser.ts"]), "open", tailDeps());

    expect(tail.mode).toBe("open");
    expect(tail.syntheticUserMessage).toContain(
      "I want to continue from the current valid project/session context",
    );
    expect(
      tail.syntheticUserMessage.match(/^- rewriting the parser as a state machine$/gm),
    ).toHaveLength(1);
    // Free-floating model constraints have no source record and are omitted.
    expect(tail.syntheticUserMessage).not.toContain(
      "adding a new runtime dependency for tokenization",
    );
    expect(tail.claims.every((claim) => claim.evidence.length > 0)).toBe(true);
    expect(tail.syntheticUserMessage).toContain("I know the following path does not work:");
    expect(tail.syntheticUserMessage).toContain("Open questions:");
    // First-person framing, no literal fabricated actions.
    expect(tail.syntheticUserMessage).not.toMatch(/\bI ran\b/i);
    expect(tail.syntheticUserMessage).not.toMatch(/\bI tested\b/i);
    // Reconciliation clause names the failed-path file.
    expect(tail.syntheticUserMessage).toContain("src/parser.ts");
    expect(tail.syntheticUserMessage).toContain("Revert or reconcile");
  });

  it("matches the open-mode snapshot", () => {
    const tail = generateTail(p, failedPathClause(["src/parser.ts"]), "open", tailDeps());
    expect(tail.syntheticUserMessage).toMatchSnapshot();
    expect(tail.syntheticAssistantMessage).toMatchSnapshot();
  });

  it("resolves auto → open when the resolution is not evidence-backed", () => {
    const tail = generateTail(
      proposal({ resolutionEvidence: { resolved: false, evidence: [] } }),
      failedPathClause(["src/parser.ts"]),
      "auto",
      tailDeps(),
    );
    expect(tail.mode).toBe("open");
  });

  it.each([null, "Prefer the line-based parser."])(
    "removes cross-kind and question duplicates before review when the visible claim changes to %s",
    (text) => {
      const duplicate = "Avoid using [redacted]";
      const tail = generateTail(
        proposal({
          failedHypotheses: [{ text: "Avoid using token=example-only", recordIndex: 1 }],
          verifiedFacts: [{ text: duplicate, recordIndex: 2 }],
          openQuestions: [duplicate, "Which check should run?", "Which check should run?"],
        }),
        failedPathClause([]),
        "open",
        tailDeps(),
      );
      expect(tail.claims.map(({ kind, text }) => [kind, text])).toEqual([
        ["failed-path", duplicate],
      ]);
      expect(tail.syntheticUserMessage.match(/^- Avoid using \[redacted\]$/gm)).toHaveLength(1);
      const reviewed = applyTailReview(tail, [{ claimId: tail.claims[0].id, text }], 800);
      expect(reviewed.syntheticUserMessage.match(/^- .+$/gm)).toEqual([
        ...(text ? [`- ${text}`] : []),
        "- Which check should run?",
      ]);
    },
  );

  it.each([
    ["an earlier claim edited to match a later claim", [p.verifiedFacts[0].text, undefined]],
    ["a later claim edited to match an earlier claim", [undefined, p.failedHypotheses[0].text]],
    ["two edits that match after redaction", ["Avoid token=first", "Avoid token=second"]],
    ["an edit matching an open question", [p.openQuestions[0], undefined]],
  ] as const)("rejects %s", (_description, texts) => {
    const tail = generateTail(p, failedPathClause([]), "open", tailDeps());
    const edits = texts.flatMap((text, index) =>
      text === undefined ? [] : [{ claimId: tail.claims[index].id, text }],
    );
    expect(() => applyTailReview(tail, edits, 800)).toThrow(
      /^replacement-tail: review leaves duplicate wording across claims or open questions$/,
    );
  });

  it("allows an edit matching a claim dropped in the same review", () => {
    const tail = generateTail(p, failedPathClause([]), "open", tailDeps());
    const [edited, dropped, kept] = tail.claims;
    const reviewed = applyTailReview(
      tail,
      [
        { claimId: edited.id, text: dropped.text },
        { claimId: dropped.id, text: null },
      ],
      800,
    );
    expect(reviewed.claims).toEqual([
      { ...edited, text: dropped.text, origin: "reviewer", evidence: [] },
      kept,
    ]);
  });

  it("renders keep/avoid hints as explicit user-owned constraints", () => {
    const deps = tailDeps();
    deps.hints = {
      keep: "the public ConfigService API",
      avoid: "a state-machine rewrite",
    };
    const tail = generateTail(
      proposal({
        failedHypotheses: [{ text: "Preserve: the public ConfigService API", recordIndex: 1 }],
        openQuestions: ["Exclude: a state-machine rewrite"],
      }),
      failedPathClause([]),
      "open",
      deps,
    );
    expect(tail.syntheticUserMessage).toContain("User-owned constraints:");
    expect(tail.syntheticUserMessage).toContain("Preserve: the public ConfigService API");
    expect(tail.syntheticUserMessage).toContain("Exclude: a state-machine rewrite");
    expect(tail.syntheticUserMessage.match(/^- .+$/gm)).toHaveLength(2);
    expect(tail.claims).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "user-constraint",
          origin: "user-hint",
          text: "Preserve: the public ConfigService API",
          evidence: [],
        }),
        expect.objectContaining({
          kind: "user-constraint",
          origin: "user-hint",
          text: "Exclude: a state-machine rewrite",
          evidence: [],
        }),
      ]),
    );
  });
});
