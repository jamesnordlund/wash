import { describe, it, expect } from "vitest";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { loadFixture, silentLogger } from "../fixtures/load.js";

const deps = { logger: silentLogger };

describe("parseJsonl — unknown event types don't crash parsing", () => {
  it("classifies an unknown type as 'unknown' and retains its raw bytes", () => {
    const line = JSON.stringify({
      type: "some-future-record-type",
      uuid: "x",
      sessionId: "s",
      payload: { anything: true },
    });
    const t = parseJsonl(line, deps);
    expect(t.records[0].type).toBe("unknown");
    expect(t.records[0].raw).toBe(line);
    expect(t.records[0].isMessage).toBe(false);
  });

  it("tolerates an unknown type in the prefix fixture without throwing", () => {
    expect(() =>
      parseJsonl(loadFixture("unknown-type-in-prefix.jsonl"), deps),
    ).not.toThrow();
    const t = parseJsonl(loadFixture("unknown-type-in-prefix.jsonl"), deps);
    expect(t.schemaFingerprint.observed_record_types).toContain("unknown");
  });

  it("tolerates an unknown type in the modified-region fixture (abort deferred to the pipeline)", () => {
    const t = parseJsonl(
      loadFixture("unknown-type-in-modified-region.jsonl"),
      deps,
    );
    expect(t.records.some((r) => r.type === "unknown")).toBe(true);
  });
});
