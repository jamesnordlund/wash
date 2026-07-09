import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFile, mkdtemp, rm, readdir } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonlCloneWriter } from "../../src/clone-writer/index.js";
import { parseJsonl } from "../../src/jsonl-parser/index.js";
import { stageSource, tail, fixedClock, seqUuidGen, silentLogger } from "./helpers.js";

const NEW_SESSION_ID = "new-session-9999";
const parserDeps = { logger: silentLogger };

function deps(cwd: string) {
  return { uuid: seqUuidGen(), clock: fixedClock(), logger: silentLogger, cwd };
}

async function readClone(clonePath: string) {
  const text = await readFile(clonePath, "utf8");
  return { text, parsed: parseJsonl(text, parserDeps) };
}

describe("JsonlCloneWriter (Tests 9, 10, 11, 25 + HIGHEST-RISK)", () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = realpathSync(await mkdtemp(join(tmpdir(), "wash-cwd-")));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("prefix records byte-identical to source except rewritten sessionId (CRLF/UTF-8)", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    for (let i = 0; i <= 1; i++) {
      const expected = transcript.records[i].raw.split('"sessionId":"sess-cr"').join(`"sessionId":"${NEW_SESSION_ID}"`);
      expect(parsed.records[i].raw).toBe(expected);
      // The CR byte from CRLF survives untouched.
      expect(parsed.records[i].raw.endsWith("\r")).toBe(true);
    }
  });

  it("removed suffix indices are absent from the clone", async () => {
    const { source, sourceBytes } = await stageSource("resolved-with-evidence.jsonl", "sess-re");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 0, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { text } = await readClone(result.clonePath);
    for (const removed of ["re-1", "re-2", "re-3", "toolu_r1"]) {
      expect(text).not.toContain(removed);
    }
    expect(text).toContain("re-0");
  });

  it("adds 1-2 synthetic message records with fresh sequential UUIDs", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const syntheticMessages = parsed.records.filter(
      (r) => r.isMessage && r.uuid !== null && r.uuid.startsWith("u-"),
    );
    expect(syntheticMessages.length).toBeGreaterThanOrEqual(1);
    expect(syntheticMessages.length).toBeLessThanOrEqual(2);
    expect(syntheticMessages.map((r) => r.uuid)).toEqual(["u-0", "u-1"]);
  });

  it("HIGHEST-RISK (a): EVERY record in the clone has sessionId === newSessionId", async () => {
    const { source, sourceBytes } = await stageSource("resolved-with-evidence.jsonl", "sess-re");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 3, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    expect(parsed.records.length).toBeGreaterThan(0);
    for (const r of parsed.records) {
      expect(r.sessionId).toBe(NEW_SESSION_ID);
    }
  });

  it("HIGHEST-RISK (b): last-prompt.leafUuid points at the final synthetic uuid", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const lastPrompt = parsed.records.find((r) => r.type === "last-prompt");
    expect(lastPrompt).toBeTruthy();
    const leafUuid = (lastPrompt!.parsed as { leafUuid: string }).leafUuid;
    // Final synthetic uuid is the assistant record (u-1), not a removed record.
    expect(leafUuid).toBe("u-1");
    const messageUuids = new Set(
      parsed.records.filter((r) => r.isMessage).map((r) => r.uuid),
    );
    expect(messageUuids.has(leafUuid)).toBe(true);
  });

  it("HIGHEST-RISK (c): first synthetic parentUuid == last preserved record's uuid", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const firstSynthetic = parsed.records.find((r) => r.uuid === "u-0")!;
    expect(firstSynthetic.parentUuid).toBe(transcript.records[1].uuid); // "cr-1"
  });

  it("HIGHEST-RISK (d): backup file exists and is byte-identical to the source", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    expect(result.backupPath).toContain(join(".claude", "washes", "backups"));
    // The backup lands under the INJECTED cwd, not process.cwd().
    expect(result.backupPath.startsWith(join(cwd, ".claude", "washes", "backups"))).toBe(true);
    const backupBytes = await readFile(result.backupPath);
    expect(backupBytes.equals(sourceBytes)).toBe(true);
  });

  it("HIGHEST-RISK (e): no dangling tool_result — every tool_result's tool_use is preserved", async () => {
    const { source, sourceBytes } = await stageSource("resolved-with-evidence.jsonl", "sess-re");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    // Preserve the full tool pair (indices 1-2) so a tool_result remains in the clone.
    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 3, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const useIds = new Set(parsed.records.flatMap((r) => r.toolUseIds));
    const resultIds = parsed.records.flatMap((r) => r.toolResultIds);
    expect(resultIds.length).toBeGreaterThan(0);
    for (const id of resultIds) {
      expect(useIds.has(id)).toBe(true);
    }
  });

  it("LAST line is the wash-provenance marker with washClone + ids", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { text } = await readClone(result.clonePath);
    const lines = text.split("\n").filter((l) => l !== "");
    const last = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
    expect(last.type).toBe("wash-provenance");
    expect(last.washClone).toBe(true);
    expect(last.sourceSessionId).toBe("sess-cr");
    expect(last.sessionId).toBe(NEW_SESSION_ID);
    expect(last.schemaFingerprint).toEqual(transcript.schemaFingerprint);
    // Exactly one provenance line per clone.
    const provCount = lines.filter((l) => l.includes('"type":"wash-provenance"')).length;
    expect(provCount).toBe(1);
    // It is not a conversation message: no parentUuid / no message chain link.
    expect(last.parentUuid).toBeUndefined();
    expect(last.message).toBeUndefined();
  });

  it("provenance marker does NOT become the resume leaf (leafUuid safe)", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const lastPrompt = parsed.records.find((r) => r.type === "last-prompt")!;
    const leafUuid = (lastPrompt.parsed as { leafUuid: string }).leafUuid;
    // leafUuid still points at the final synthetic ASSISTANT message, not the marker.
    expect(leafUuid).toBe("u-1");
    const messageUuids = new Set(
      parsed.records.filter((r) => r.isMessage).map((r) => r.uuid),
    );
    expect(messageUuids.has(leafUuid)).toBe(true);
  });

  it("appending the marker leaves prefix bytes untouched", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    for (let i = 0; i <= 1; i++) {
      const expected = transcript.records[i].raw
        .split('"sessionId":"sess-cr"')
        .join(`"sessionId":"${NEW_SESSION_ID}"`);
      expect(parsed.records[i].raw).toBe(expected);
    }
  });

  it("re-parsing a clone classifies the marker as a KNOWN type (not unknown)", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const prov = parsed.records.find(
      (r) => (r.parsed as { type?: unknown } | null)?.type === "wash-provenance",
    )!;
    expect(prov.type).toBe("wash-provenance");
    expect(prov.type).not.toBe("unknown");
    expect(parsed.records.some((r) => r.type === "unknown")).toBe(false);
  });

  it("clone filename stem == newSessionId", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    expect(result.clonePath.endsWith(`${NEW_SESSION_ID}.jsonl`)).toBe(true);
    expect(result.newSessionId).toBe(NEW_SESSION_ID);
  });

  it("never touches the original session file", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);
    const before = await readFile(source.originalPath!);

    await JsonlCloneWriter.write(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const after = await readFile(source.originalPath!);
    expect(after.equals(before)).toBe(true);

    // Sanity: the clone is a distinct file in the same dir.
    const entries = await readdir(join(source.originalPath!, ".."));
    expect(entries).toContain(`${NEW_SESSION_ID}.jsonl`);
  });
});
