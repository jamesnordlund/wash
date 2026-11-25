import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFile, mkdtemp, rm, readdir, stat } from "node:fs/promises";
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

async function writeClone(
  req: Parameters<typeof JsonlCloneWriter.stage>[0],
  writerDeps: Parameters<typeof JsonlCloneWriter.stage>[1],
) {
  const staged = await JsonlCloneWriter.stage(req, writerDeps);
  return JsonlCloneWriter.publish(staged, writerDeps);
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

  it("keeps the final session path absent until atomic publication", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);
    const writerDeps = deps(cwd);
    const staged = await JsonlCloneWriter.stage(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      writerDeps,
    );
    await expect(stat(staged.candidatePath)).resolves.toBeTruthy();
    await expect(stat(staged.clonePath)).rejects.toMatchObject({ code: "ENOENT" });
    await JsonlCloneWriter.discard(staged, writerDeps);
  });

  it("prefix records byte-identical to source except rewritten sessionId (CRLF/UTF-8)", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    for (let i = 0; i <= 1; i++) {
      const expected = transcript.records[i].raw
        .split('"sessionId":"sess-cr"')
        .join(`"sessionId":"${NEW_SESSION_ID}"`);
      expect(parsed.records[i].raw).toBe(expected);
      // The CR byte from CRLF survives untouched.
      expect(parsed.records[i].raw.endsWith("\r")).toBe(true);
    }
  });

  it("removed suffix indices are absent from the clone", async () => {
    const { source, sourceBytes } = await stageSource("resolved-with-evidence.jsonl", "sess-re");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 0, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { text } = await readClone(result.clonePath);
    for (const removed of ["re-1", "re-2", "re-3", "toolu_r1"]) {
      expect(text).not.toContain(removed);
    }
    expect(text).toContain("re-0");
  });

  it("adds exactly one native-shaped corrective user record", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const syntheticMessages = parsed.records.filter(
      (r) => r.isMessage && r.uuid !== null && r.uuid.startsWith("u-"),
    );
    expect(syntheticMessages.map((r) => r.uuid)).toEqual(["u-0"]);
    const raw = syntheticMessages[0].raw;
    expect(raw).toContain('"version":"2.1.220"');
    expect(raw).not.toContain('"version":"wash"');
    expect(raw).not.toContain("wash-synthetic");
  });

  it("HIGHEST-RISK (a): EVERY record in the clone has sessionId === newSessionId", async () => {
    const { source, sourceBytes } = await stageSource("resolved-with-evidence.jsonl", "sess-re");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 3, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    expect(parsed.records.length).toBeGreaterThan(0);
    for (const r of parsed.records) {
      expect(r.sessionId).toBe(NEW_SESSION_ID);
    }
  });

  it("HIGHEST-RISK (b): does not invent a last-prompt record", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const lastPrompt = parsed.records.find((r) => r.type === "last-prompt");
    expect(lastPrompt).toBeUndefined();
    expect(result.expectedLeafUuid).toBe("u-0");
  });

  it("HIGHEST-RISK (c): first synthetic parentUuid == last preserved record's uuid", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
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

    const result = await writeClone(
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
    const result = await writeClone(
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

  it("LAST line is the corrective user turn, with provenance kept out of vendor JSONL", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { text } = await readClone(result.clonePath);
    const lines = text.split("\n").filter((l) => l !== "");
    const last = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
    expect(last.type).toBe("user");
    expect(last.uuid).toBe("u-0");
    expect(last.sessionId).toBe(NEW_SESSION_ID);
    expect(text).not.toContain("wash-provenance");
    expect(text).not.toContain("washClone");
  });

  it("the corrective user message is the intended resume leaf", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    const leaf = parsed.records.find((r) => r.uuid === result.expectedLeafUuid)!;
    expect(leaf.type).toBe("user");
    expect(parsed.records.some((r) => r.parentUuid === leaf.uuid)).toBe(false);
  });

  it("appending the corrective user record leaves prefix bytes untouched", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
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

  it("re-parsing a clone sees only native known record types", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
      { transcript, preserveThroughIndex: 1, tail: tail(), source, newSessionId: NEW_SESSION_ID },
      deps(cwd),
    );

    const { parsed } = await readClone(result.clonePath);
    expect(parsed.records.some((r) => r.type === "unknown")).toBe(false);
    expect(
      parsed.records.some(
        (r) => (r.parsed as { type?: unknown } | null)?.type === "wash-provenance",
      ),
    ).toBe(false);
  });

  it("clone filename stem == newSessionId", async () => {
    const { source, sourceBytes } = await stageSource("crlf-utf8.jsonl", "sess-cr");
    const transcript = parseJsonl(sourceBytes.toString("utf8"), parserDeps);

    const result = await writeClone(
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

    await writeClone(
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
