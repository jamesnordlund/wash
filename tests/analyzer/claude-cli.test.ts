import { describe, it, expect, vi } from "vitest";
import {
  ClaudeCliBackend,
  coarseScan,
  parseLooseJson,
  safeClaudeEnvironment,
  type RunClaudeProcess,
} from "../../src/analyzer/claude-cli.js";
import { HeuristicBackend } from "../../src/analyzer/heuristic.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import type { AnalyzerInput } from "../../src/analyzer/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const parserDeps = { logger: silentLogger };

// These tests exercise the LEGACY single-call path (K=1): no ensemble, no
// agreement field, one runner invocation per attempt. The K>1 self-consistency
// ensemble is covered in consistency.test.ts.
function inputFor(fixture: string): AnalyzerInput {
  return {
    transcript: parseJsonl(loadFixture(fixture), parserDeps),
    mode: "auto",
    hints: {},
    repoState: {
      branch: null,
      git_status: null,
      changed_files: [],
      recent_commits: [],
      isRepo: false,
    },
    samples: 1,
  };
}

function ok(stdout: string): { stdout: string; stderr: string; code: number } {
  return { stdout, stderr: "", code: 0 };
}

const validEnvelope = JSON.stringify({
  boundaryCandidates: [
    { idealIndex: 1, confidence: "high", summary: "onset", evidence: ["model"] },
  ],
  verifiedFacts: [{ text: "a user statement", recordIndex: 0 }],
  openQuestions: [],
  negativeConstraints: [],
  resolutionEvidence: { resolved: false, evidence: [] },
  relevantFiles: [],
});

const structuredEnvelope = {
  type: "result",
  subtype: "success",
  is_error: false,
  duration_ms: 1234,
  duration_api_ms: 1100,
  num_turns: 1,
  result: "",
  session_id: "22c9f781-1757-4482-908e-91b53696a967",
  total_cost_usd: 0.01,
  structured_output: JSON.parse(validEnvelope),
};

describe("ClaudeCliBackend — invalid JSON → repair → heuristic fallback", () => {
  it("retries exactly once then falls back to the heuristic backend", async () => {
    const runner = vi.fn<RunClaudeProcess>(async () => ok("this is not json {{{"));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });

    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));

    // First attempt + one repair retry = exactly two runner invocations.
    expect(runner).toHaveBeenCalledTimes(2);
    // Fallback proposal matches the heuristic backend's output.
    const heuristic = await new HeuristicBackend().analyze(inputFor("user-correction.jsonl"));
    expect(proposal.boundaryCandidates).toEqual(heuristic.boundaryCandidates);
  });

  it("no real process is spawned — the injected runner is the only invocation", async () => {
    const runner = vi.fn<RunClaudeProcess>(async () => ok("garbage"));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    await backend.analyze(inputFor("user-correction.jsonl"));
    // execFile-based system runner is never reached; only our fake ran.
    expect(runner).toHaveBeenCalled();
    for (const call of runner.mock.calls) {
      expect(call[0]).toEqual(
        expect.arrayContaining([
          "--safe-mode",
          "-p",
          "--tools",
          "",
          "--strict-mcp-config",
          "--disable-slash-commands",
          "--no-session-persistence",
          "--no-chrome",
          "--max-turns",
          "1",
          "--json-schema",
        ]),
      );
    }
  });
});

describe("ClaudeCliBackend — valid envelope parses", () => {
  it.each(["", '{"boundaryCandidates":[]}'])(
    "uses structured output on the first attempt with result %j",
    async (result) => {
      const stdout = JSON.stringify({ ...structuredEnvelope, result });
      const runner = vi.fn<RunClaudeProcess>(async () => ok(stdout));
      const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });

      const proposal = await backend.analyze(inputFor("user-correction.jsonl"));

      expect(runner).toHaveBeenCalledTimes(1);
      expect(proposal.boundaryCandidates).toMatchObject([{ idealIndex: 1, summary: "onset" }]);
    },
  );

  it("parses a valid canned envelope into a well-formed proposal (no retry)", async () => {
    const runner = vi.fn<RunClaudeProcess>(async () => ok(validEnvelope));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(proposal.boundaryCandidates).toEqual([
      {
        idealIndex: 1,
        confidence: "high",
        summary: "onset",
        evidence: ["model"],
        strength: 0.9,
        support: 1,
        distinctSignalClasses: 1,
      },
    ]);
  });

  it("redacts transcript snippets and typed hints before invoking Claude", async () => {
    const secret = "sk-ABCDEF0123456789abcdefGHIJ";
    const input = inputFor("user-correction.jsonl");
    input.transcript = parseJsonl(
      loadFixture("user-correction.jsonl").replace(
        "Please rename the config loader to ConfigService.",
        `Please use ${secret}`,
      ),
      parserDeps,
    );
    input.hints = { free: `credential ${secret}` };
    const runner = vi.fn<RunClaudeProcess>(async () => ok(validEnvelope));
    await new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger }).analyze(input);
    const prompt = runner.mock.calls[0][1];
    expect(prompt).not.toContain(secret);
    expect(prompt).toContain("[redacted]");
  });

  it("extracts a payload nested in a result envelope", async () => {
    const wrapped = JSON.stringify({ type: "result", result: validEnvelope });
    const runner = vi.fn<RunClaudeProcess>(async () => ok(wrapped));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(proposal.boundaryCandidates.length).toBe(1);
  });
});

describe("ClaudeCliBackend — shape mismatch degrades safely", () => {
  it.each([
    ["malformed structured output", { structured_output: { boundaryCandidates: [null] } }],
    ["null structured output", { structured_output: null }],
    ["an error flag", { is_error: true }],
    ["an error subtype", { subtype: "error_max_structured_output_retries" }],
    ["a legacy error envelope", { is_error: true, structured_output: undefined }],
  ])("repairs once then falls back on %s", async (_label, invalidFields) => {
    const stdout = JSON.stringify({
      ...structuredEnvelope,
      result: validEnvelope,
      ...invalidFields,
    });
    const runner = vi.fn<RunClaudeProcess>(async () => ok(stdout));
    const backend = new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger });
    const input = inputFor("user-correction.jsonl");

    const proposal = await backend.analyze(input);

    expect(runner).toHaveBeenCalledTimes(2);
    expect(runner.mock.calls[1][1]).toContain("Your previous reply was not valid JSON");
    expect(proposal.boundaryCandidates).toEqual(
      (await new HeuristicBackend().analyze(input)).boundaryCandidates,
    );
  });

  it("treats a well-formed-but-wrong-shape reply as invalid → repair → fallback", async () => {
    // Valid JSON, but not a proposal (no boundaryCandidates array).
    const runner = vi.fn<RunClaudeProcess>(async () =>
      ok(JSON.stringify({ unexpected: "envelope", value: 42 })),
    );
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(2);
    const heuristic = await new HeuristicBackend().analyze(inputFor("user-correction.jsonl"));
    expect(proposal.boundaryCandidates).toEqual(heuristic.boundaryCandidates);
  });

  it("does not crash on a non-zero exit code", async () => {
    const runner = vi.fn<RunClaudeProcess>(async () => ({
      stdout: "",
      stderr: "boom",
      code: 1,
    }));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(2);
    expect(proposal).toBeTruthy();
  });
});

describe("parseLooseJson — tolerant salvage of model text", () => {
  it("parses raw JSON directly", () => {
    expect(parseLooseJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("strips a ```json fence", () => {
    const s = '```json\n{"a":1}\n```';
    expect(parseLooseJson(s)).toEqual({ a: 1 });
  });

  it("strips a bare ``` fence", () => {
    const s = '```\n{"a":1}\n```';
    expect(parseLooseJson(s)).toEqual({ a: 1 });
  });

  it("extracts the first balanced object from surrounding prose", () => {
    const s = 'Here is the result: {"a":{"b":2}} — hope that helps!';
    expect(parseLooseJson(s)).toEqual({ a: { b: 2 } });
  });

  it("respects strings/escapes when brace-matching", () => {
    const s = 'prose {"k":"a } { \\" b"} tail';
    expect(parseLooseJson(s)).toEqual({ k: 'a } { " b' });
  });

  it("returns null on unparseable garbage", () => {
    expect(parseLooseJson("this is not json {{{")).toBeNull();
  });
});

describe("safeClaudeEnvironment", () => {
  it("keeps auth/network essentials and strips ambient execution customization", () => {
    const env = safeClaudeEnvironment({
      PATH: "/bin",
      HOME: "/home/test",
      ANTHROPIC_API_KEY: "secret",
      HTTPS_PROXY: "http://proxy",
      NODE_OPTIONS: "--require hostile.js",
      CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "/untrusted",
    });
    expect(env.PATH).toBe("/bin");
    expect(env.ANTHROPIC_API_KEY).toBe("secret");
    expect(env.HTTPS_PROXY).toBe("http://proxy");
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD).toBeUndefined();
  });
});

describe("ClaudeCliBackend — extractPayload salvages realistic output", () => {
  it("salvages a ```json-fenced result string", async () => {
    const wrapped = JSON.stringify({
      type: "result",
      is_error: false,
      result: "```json\n" + validEnvelope + "\n```",
      session_id: "abc",
    });
    const runner = vi.fn<RunClaudeProcess>(async () => ok(wrapped));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(proposal.boundaryCandidates.length).toBe(1);
  });

  it("salvages a prose-wrapped result with a {…} block", async () => {
    const wrapped = JSON.stringify({
      type: "result",
      result: `Sure, here you go: ${validEnvelope} Let me know if you need more.`,
    });
    const runner = vi.fn<RunClaudeProcess>(async () => ok(wrapped));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(proposal.boundaryCandidates.length).toBe(1);
  });

  it("salvages a content array-of-text-blocks envelope", async () => {
    const wrapped = JSON.stringify({
      type: "message",
      content: [
        { type: "text", text: validEnvelope.slice(0, 20) },
        { type: "text", text: validEnvelope.slice(20) },
      ],
    });
    const runner = vi.fn<RunClaudeProcess>(async () => ok(wrapped));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(proposal.boundaryCandidates.length).toBe(1);
  });

  it("accepts a bare proposal object with no envelope", async () => {
    const runner = vi.fn<RunClaudeProcess>(async () => ok(validEnvelope));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(proposal.boundaryCandidates.length).toBe(1);
  });

  it("falls back on genuinely unparseable result text (repair then heuristic)", async () => {
    const wrapped = JSON.stringify({ type: "result", result: "no json here {{{" });
    const runner = vi.fn<RunClaudeProcess>(async () => ok(wrapped));
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    const proposal = await backend.analyze(inputFor("user-correction.jsonl"));
    expect(runner).toHaveBeenCalledTimes(2);
    const heuristic = await new HeuristicBackend().analyze(inputFor("user-correction.jsonl"));
    expect(proposal.boundaryCandidates).toEqual(heuristic.boundaryCandidates);
  });
});

describe("ClaudeCliBackend — buildPrompt specifies schema and includes content", () => {
  it("prompt carries the boundaryCandidates schema key and record content", async () => {
    let captured = "";
    const runner = vi.fn<RunClaudeProcess>(async (_args, prompt) => {
      captured = prompt;
      return ok(validEnvelope);
    });
    const backend = new ClaudeCliBackend({
      runClaudeProcess: runner,
      logger: silentLogger,
    });
    await backend.analyze(inputFor("user-correction.jsonl"));

    expect(captured).toContain("boundaryCandidates");
    expect(captured).toContain("Return ONLY a single JSON object");
    // At least one record's content snippet is present (index-labelled line).
    expect(captured).toMatch(/#\d+ \w+.*: \S/);
  });

  it("passes every hint mode as a typed block", async () => {
    let captured = "";
    const runner = vi.fn<RunClaudeProcess>(async (_args, prompt) => {
      captured = prompt;
      return ok(validEnvelope);
    });
    const input = inputFor("user-correction.jsonl");
    input.hints = {
      free: "general",
      since: "start here",
      before: "before here",
      after: "after here",
      keep: "preserve this",
      avoid: "exclude this",
    };
    await new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger }).analyze(input);
    expect(captured).toContain('"onset_at_or_after":"start here"');
    expect(captured).toContain('"cut_before":"before here"');
    expect(captured).toContain('"cut_after":"after here"');
    expect(captured).toContain('"must_preserve":["preserve this"]');
    expect(captured).toContain('"must_exclude":["exclude this"]');
    expect(captured).toContain('"general_context":"general"');
  });
});

describe("coarseScan — long-transcript windowing", () => {
  it("returns a single window for short transcripts", () => {
    const windows = coarseScan(inputFor("user-correction.jsonl"));
    expect(windows).toEqual([{ start: 0, end: 4 }]);
  });

  it("includes late-session content in the coarse prompt and runs a localized refinement", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 260; i++) {
      const content =
        i === 259 ? `LATE_ONSET_SENTINEL ${"z".repeat(300)}` : `record-${i} ${"x".repeat(300)}`;
      lines.push(
        JSON.stringify({
          type: i % 2 === 0 ? "user" : "assistant",
          uuid: `long-${i}`,
          parentUuid: i === 0 ? null : `long-${i - 1}`,
          sessionId: "long-session",
          version: "2.1.220",
          isSidechain: false,
          userType: i % 2 === 0 ? "external" : undefined,
          message: {
            role: i % 2 === 0 ? "user" : "assistant",
            content,
          },
        }),
      );
    }
    const input: AnalyzerInput = {
      ...inputFor("user-correction.jsonl"),
      transcript: parseJsonl(lines.join("\n") + "\n", parserDeps),
    };
    const prompts: string[] = [];
    const lateEnvelope = JSON.stringify({
      ...JSON.parse(validEnvelope),
      boundaryCandidates: [
        { idealIndex: 250, confidence: "high", summary: "late onset", evidence: ["late"] },
      ],
    });
    const runner = vi.fn<RunClaudeProcess>(async (_args, prompt) => {
      prompts.push(prompt);
      return ok(lateEnvelope);
    });
    await new ClaudeCliBackend({ runClaudeProcess: runner, logger: silentLogger }).analyze(input);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(prompts[0]).toContain("coarse window localization");
    expect(prompts[0]).toContain("LATE_ONSET_SENTINEL");
    expect(prompts[1]).toContain("localized full-fidelity refinement");
    expect(prompts[1]).toContain("#250");
  });
});
