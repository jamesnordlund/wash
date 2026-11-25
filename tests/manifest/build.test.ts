import { describe, it, expect } from "vitest";
import { buildManifest, washTimestamp } from "../../src/manifest/index.js";
import { manifestContext, fixedClock } from "./helpers.js";

describe("buildManifest — v0.3 shape", () => {
  it("assembles the full v0.3 shape", () => {
    const m = buildManifest(manifestContext());
    expect(m.version).toBe("0.3");
    expect(m.mode).toBe("auto");
    expect(m.source_session.type).toBe("jsonl");
    expect(m.whitewashed_session.resume_command).toBe("claude --resume new-uuid");
    expect(m.boundary.preserve_through.message_index).toBe(4);
    expect(m.verified_facts[0]).toEqual({
      claim: "zero runtime deps is required",
      evidence: "user statement",
      confidence: "medium",
      record_index: 2,
    });
    expect(m.evidence_backed_claims[0]).toEqual(
      expect.objectContaining({
        id: "failed-path-example",
        origin: "transcript",
      }),
    );
    expect(m.failed_paths_to_avoid[0].path).toBe("state-machine rewrite");
    expect(m.failed_paths_to_avoid[0].repo_cleanup_needed).toBe("yes");
    expect(m.commands_and_tests[0]).toEqual({
      command: "npm test",
      result: "pass",
      notes: "",
      record_index: 8,
    });
    expect(m.open_questions).toEqual(["snap forward or backward on ties?"]);
    expect(m.relevant_files).toEqual(["src/parser.ts"]);
    expect(m.schema_fingerprint.cli_version).toBe("2.1.220");
    expect(m.distillation).toEqual({
      prefix_distilled: false,
      tail_replaced: true,
      happy_path_rewrite: false,
    });
  });

  it("marks the active context as not mentioning prior-agent failure", () => {
    const m = buildManifest(manifestContext());
    expect(m.replacement_tail.active_context_mentions_prior_agent_failure).toBe(false);
  });

  it("maps stdin source to unknown type", () => {
    const m = buildManifest(
      manifestContext({
        source: { kind: "stdin", originalPath: null, sessionId: null },
      }),
    );
    expect(m.source_session.type).toBe("unknown");
    expect(m.source_session.path).toBeNull();
  });

  it("matches the manifest JSON snapshot with a fixed clock created_at", () => {
    const m = buildManifest(manifestContext());
    const stamped = { ...m, created_at: fixedClock().now().toISOString() };
    expect(JSON.stringify(stamped, null, 2)).toMatchSnapshot();
  });

  it("washTimestamp produces a no-colon UTC stamp", () => {
    expect(washTimestamp(fixedClock())).toBe("2026-07-07T21-14-33Z");
    expect(washTimestamp(fixedClock())).not.toContain(":");
  });

  it("redacts transcript-derived secrets but preserves normal prose (D-01)", () => {
    // Keep this distinct from the fixture's deliberately valid SHA-256 claim
    // evidence, which is an integrity value and must remain in the manifest.
    const hex = "b".repeat(60);
    const m = buildManifest(
      manifestContext({
        proposal: {
          verifiedFacts: [
            {
              text: "tool output: export TOKEN=sk-ABCDEF0123456789abcdefGHIJ",
              recordIndex: 2,
              evidence: `digest ${hex}`,
            },
          ],
          userInstructions: [],
          agentSpeculation: [],
          failedHypotheses: [
            {
              text: "auth via Bearer zzzTOKENvalue1234567",
              recordIndex: 6,
              evidence: "left creds in the log",
            },
          ],
          refutedHypotheses: [
            {
              text: "assumed the key was password=hunter2secret",
              recordIndex: 7,
              evidence: "corrected: keep it out of source",
            },
          ],
          toolObservations: [],
          testResults: [
            {
              command: "curl -H 'Authorization: Bearer zzzTOKENvalue1234567'",
              result: "fail",
              recordIndex: 8,
            },
          ],
          codeEdits: [],
          revertedEdits: [],
          openQuestions: ["should we rotate sk-ABCDEF0123456789abcdefGHIJ?"],
          negativeConstraints: [],
          boundaryCandidates: [],
          resolutionEvidence: { resolved: false, evidence: [] },
          relevantFiles: ["src/parser.ts"],
        },
      }),
    );

    const json = JSON.stringify(m);
    expect(json).not.toContain("sk-ABCDEF0123456789abcdefGHIJ");
    expect(json).not.toContain("zzzTOKENvalue1234567");
    expect(json).not.toContain("hunter2secret");
    expect(json).not.toContain(hex);
    expect(json).toContain("[redacted]");
    // Normal prose survives.
    expect(m.corrected_conclusions[0].evidence).toContain("keep it out of source");
    expect(m.relevant_files).toEqual(["src/parser.ts"]);
  });
});
