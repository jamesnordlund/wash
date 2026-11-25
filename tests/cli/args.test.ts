import { describe, it, expect } from "vitest";
import { parseArgs, UsageError } from "../../src/cli/args.js";

describe("parseArgs", () => {
  it("defaults to auto mode / default strategy / .claude/washes", () => {
    const o = parseArgs([]);
    expect(o.mode).toBe("auto");
    expect(o.strategy).toBe("default");
    expect(o.input).toBe("auto");
    expect(o.projectRoot).toBeNull();
    expect(o.outputDir).toBe(".claude/washes");
    expect(o.tokenCap).toBe(800);
    expect(o.dryRun).toBe(false);
    expect(o.review).toBe(true);
    expect(o.force).toBe(false);
  });

  it("--force sets the force flag (default false)", () => {
    expect(parseArgs([]).force).toBe(false);
    expect(parseArgs(["--force"]).force).toBe(true);
  });

  it("parses the full non-deferred flag set", () => {
    const o = parseArgs([
      "--mode",
      "open",
      "--turn",
      "7",
      "--conservative",
      "--hint",
      "the api surface",
      "--since",
      "s",
      "--before",
      "b",
      "--after",
      "a",
      "--keep",
      "k",
      "--avoid",
      "v",
      "--input",
      "/tmp/x.jsonl",
      "--project-root",
      "/tmp/project",
      "--output-dir",
      "out",
      "--dry-run",
      "--review",
      "--heuristics-only",
      "--token-cap",
      "500",
      "--resume-smoke-test",
    ]);
    expect(o.mode).toBe("open");
    expect(o.turn).toBe(7);
    expect(o.strategy).toBe("conservative");
    expect(o.hints).toEqual({
      free: "the api surface",
      since: "s",
      before: "b",
      after: "a",
      keep: "k",
      avoid: "v",
    });
    expect(o.input).toBe("/tmp/x.jsonl");
    expect(o.projectRoot).toBe("/tmp/project");
    expect(o.outputDir).toBe("out");
    expect(o.dryRun).toBe(true);
    expect(o.review).toBe(true);
    expect(o.forceHeuristics).toBe(true);
    expect(o.tokenCap).toBe(500);
    expect(o.resumeSmokeTest).toBe(true);
  });

  it("--aggressive and --no-model set the right fields", () => {
    const o = parseArgs(["--aggressive", "--no-model"]);
    expect(o.strategy).toBe("aggressive");
    expect(o.forceHeuristics).toBe(true);
  });

  it("treats a bare positional as --hint", () => {
    const o = parseArgs(["the plugin registry path was bad"]);
    expect(o.hints.free).toBe("the plugin registry path was bad");
  });

  it("rejects formerly advertised no-op flags", () => {
    for (const flag of [
      "--rewrite-happy-path",
      "--distill-prefix",
      "--distill-all",
      "--compress-prefix",
      "--preserve-user-turns",
      "--provider",
    ]) {
      expect(() => parseArgs([flag])).toThrow(UsageError);
    }
  });

  it("throws UsageError on an unknown flag", () => {
    expect(() => parseArgs(["--nope"])).toThrow(UsageError);
  });

  it("throws UsageError when a value flag is missing its value", () => {
    expect(() => parseArgs(["--mode"])).toThrow(UsageError);
  });

  it("throws UsageError on an invalid --mode value", () => {
    expect(() => parseArgs(["--mode", "sideways"])).toThrow(UsageError);
  });
});

describe("parseArgs — --samples / --consistency", () => {
  it("defaults samples to 3 when the flag is absent", () => {
    expect(parseArgs([]).samples).toBe(3);
  });

  it("parses --samples 4", () => {
    expect(parseArgs(["--samples", "4"]).samples).toBe(4);
  });

  it("--consistency is an alias for --samples", () => {
    expect(parseArgs(["--consistency", "2"]).samples).toBe(2);
  });

  it("--samples 1 disables the ensemble (legacy single call)", () => {
    expect(parseArgs(["--samples", "1"]).samples).toBe(1);
  });

  it("--samples 9 clamps to 5 (the notice is surfaced by run)", () => {
    expect(parseArgs(["--samples", "9"]).samples).toBe(5);
  });

  it("--samples 0 is a usage error", () => {
    expect(() => parseArgs(["--samples", "0"])).toThrow(UsageError);
  });

  it("--samples with a non-integer is a usage error", () => {
    expect(() => parseArgs(["--samples", "abc"])).toThrow(UsageError);
  });

  it("rejects partially numeric and unsafe integer values", () => {
    for (const [flag, value] of [
      ["--samples", "1oops"],
      ["--turn", "3.5"],
      ["--token-cap", "800x"],
      ["--turn", "9007199254740992"],
    ]) {
      expect(() => parseArgs([flag, value])).toThrow(UsageError);
    }
  });
});
