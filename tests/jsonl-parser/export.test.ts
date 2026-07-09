import { describe, it, expect } from "vitest";
import { parseExport, parseStdin } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const deps = { logger: silentLogger };

describe("parseExport — exported transcript → ordered turns + ≥1 correction", () => {
  it("infers ordered speaker turns", () => {
    const t = parseExport(loadFixture("export.txt"), deps);
    expect(t.records.length).toBeGreaterThanOrEqual(4);
    expect(t.records.map((r) => r.type).slice(0, 4)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    // logical turns start on each user record
    expect(t.logicalTurns.length).toBeGreaterThanOrEqual(2);
    expect(t.logicalTurns[0].startIndex).toBe(0);
  });

  it("detects at least one correction turn", () => {
    const t = parseExport(loadFixture("export.txt"), deps);
    const corrections = t.records.filter(
      (r) => (r.parsed as { isCorrection?: boolean }).isCorrection === true,
    );
    expect(corrections.length).toBeGreaterThanOrEqual(1);
  });

  it("preserves multi-line assistant block text", () => {
    const text = "User: do a thing\nAssistant: line one\nline two\nUser: ok";
    const t = parseExport(text, deps);
    expect(t.records[1].type).toBe("assistant");
    expect((t.records[1].parsed as { text: string }).text).toBe(
      "line one\nline two",
    );
  });
});

describe("parseStdin", () => {
  it("parses stdin text identically to parseExport", () => {
    const text = loadFixture("stdin.txt");
    const a = parseStdin(text, deps);
    const b = parseExport(text, deps);
    expect(a.records.map((r) => r.type)).toEqual(b.records.map((r) => r.type));
    const corrections = a.records.filter(
      (r) => (r.parsed as { isCorrection?: boolean }).isCorrection === true,
    );
    expect(corrections.length).toBeGreaterThanOrEqual(1);
  });
});
