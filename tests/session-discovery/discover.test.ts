import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  discoverSource,
  disposeSource,
  snapshotCopy,
  normalizeSessionId,
  resolveProjectSessionDir,
  type DiscoveryDeps,
} from "../../src/session-discovery/index.js";

const NORMAL = `{"type":"user","uuid":"u0","sessionId":"s","message":{"role":"user","content":"hello there"}}\n`;
const CLONE = `{"type":"user","uuid":"c0","sessionId":"c","message":{"role":"user","content":"hi"}}\n`;
// A session that merely INVOKED /wash earlier (no clone marker): a legitimate
// future wash target, must NOT be excluded from discovery.
const WASH_INVOKED = `{"type":"user","uuid":"w0","sessionId":"w","message":{"role":"user","content":"/wash"}}\n{"type":"system","subtype":"local_command","command":"/wash","content":"Running /wash"}\n`;
// A session that merely DISCUSSES washing (phrase present, no marker): also NOT
// a clone and must NOT be excluded.
const WASH_DISCUSSED = `{"type":"user","uuid":"d0","sessionId":"d","message":{"role":"user","content":"we were washing the session earlier"}}\n`;

function silentLogger() {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      info() {},
      warn(m: string) {
        warnings.push(m);
      },
      error() {},
    },
  };
}

describe("normalizeSessionId", () => {
  it("strips the documented session_ prefix", () => {
    expect(normalizeSessionId("session_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")).toBe(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
  });

  it("passes a bare UUID through unchanged", () => {
    expect(normalizeSessionId("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")).toBe(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
  });

  it("returns null for unset, empty, or prefix-only values", () => {
    expect(normalizeSessionId(undefined)).toBeNull();
    expect(normalizeSessionId("")).toBeNull();
    expect(normalizeSessionId("session_")).toBeNull();
  });
});

describe("discoverSource + snapshotCopy", () => {
  let home: string;
  let cwd: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "wash-home-"));
    cwd = join(home, "project");
    await mkdir(cwd, { recursive: true });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  async function stage(name: string, content: string, mtime: Date): Promise<string> {
    const dir = resolveProjectSessionDir(cwd, home);
    await mkdir(dir, { recursive: true });
    const path = join(dir, name);
    await writeFile(path, content);
    await utimes(path, mtime, mtime);
    return path;
  }

  async function recordClone(sessionId: string): Promise<void> {
    const dir = join(cwd, ".claude", "washes");
    await mkdir(dir, { recursive: true });
    const manifest = `2026-07-07T21-14-33Z-${sessionId}-wash.json`;
    const body = JSON.stringify({
      whitewashed_session: { session_id: sessionId },
    });
    await writeFile(join(dir, manifest), body);
    await writeFile(
      join(dir, `2026-07-07T21-14-33Z-${sessionId}-wash.ready`),
      JSON.stringify({
        manifest,
        manifest_sha256: createHash("sha256").update(body).digest("hex"),
        clone_session_id: sessionId,
      }),
    );
  }

  function deps(interactive = false): DiscoveryDeps {
    return {
      clock: { now: () => new Date("2026-07-07T21:14:33.000Z") },
      logger: silentLogger().logger,
      homeDir: home,
      cwd,
      interactive,
    };
  }

  it("picks the newest non-clone JSONL using external manifest lineage", async () => {
    await stage("old.jsonl", NORMAL, new Date("2026-07-07T10:00:00Z"));
    await stage("new.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    await stage("clone.jsonl", CLONE, new Date("2026-07-07T21:00:00Z"));
    await recordClone("clone");

    const source = await discoverSource({ input: "auto", deps: deps() });
    expect(source.originalPath?.endsWith("new.jsonl")).toBe(true);
    expect(source.kind).toBe("jsonl");
  });

  it("does NOT exclude a session that merely invoked /wash earlier (no clone marker)", async () => {
    await stage("old.jsonl", NORMAL, new Date("2026-07-07T10:00:00Z"));
    await stage("wash-invoked.jsonl", WASH_INVOKED, new Date("2026-07-07T20:00:00Z"));

    const source = await discoverSource({ input: "auto", deps: deps() });
    expect(source.originalPath?.endsWith("wash-invoked.jsonl")).toBe(true);
  });

  it("does NOT exclude a session that merely discusses washing (phrase, no marker)", async () => {
    await stage("old.jsonl", NORMAL, new Date("2026-07-07T10:00:00Z"));
    await stage("discussed.jsonl", WASH_DISCUSSED, new Date("2026-07-07T20:00:00Z"));

    const source = await discoverSource({ input: "auto", deps: deps() });
    expect(source.originalPath?.endsWith("discussed.jsonl")).toBe(true);
  });

  it("newest-non-clone selection: skips a newer clone and picks the newest real session", async () => {
    await stage("older.jsonl", NORMAL, new Date("2026-07-07T18:00:00Z"));
    await stage("newer.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    await stage("newest-clone.jsonl", CLONE, new Date("2026-07-07T22:00:00Z"));
    await recordClone("newest-clone");

    const source = await discoverSource({ input: "auto", deps: deps() });
    expect(source.originalPath?.endsWith("newer.jsonl")).toBe(true);
  });

  it("does not trust a tampered readiness marker as clone lineage", async () => {
    await stage("older.jsonl", NORMAL, new Date("2026-07-07T18:00:00Z"));
    await stage("tampered.jsonl", CLONE, new Date("2026-07-07T22:00:00Z"));
    await recordClone("tampered");
    const washes = join(cwd, ".claude", "washes");
    const manifest = (await readdir(washes)).find((entry) => entry.endsWith("-wash.json"))!;
    await writeFile(join(washes, manifest), JSON.stringify({
      whitewashed_session: { session_id: "some-other-session" },
    }));

    const source = await discoverSource({ input: "auto", deps: deps() });
    expect(source.originalPath?.endsWith("tampered.jsonl")).toBe(true);
  });

  it("non-interactive ambiguity picks newest with an explicit warning", async () => {
    const { warnings, logger } = silentLogger();
    const d: DiscoveryDeps = { ...deps(), logger };
    await stage("a.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    await stage("b.jsonl", NORMAL, new Date("2026-07-07T20:01:00Z"));

    const source = await discoverSource({ input: "auto", deps: d });
    expect(source.originalPath?.endsWith("b.jsonl")).toBe(true);
    expect(warnings.some((w) => w.includes("multiple recent sessions"))).toBe(true);
  });

  it("snapshotCopy always copies the source to a distinct temp path", async () => {
    const path = await stage("live.jsonl", NORMAL, new Date());
    const snap = await snapshotCopy(path, deps());
    expect(snap.snapshotPath).not.toBe(path);
    expect(await readFile(snap.snapshotPath, "utf8")).toBe(NORMAL);
    await rm(snap.snapshotRoot, { recursive: true, force: true });
  });

  it("discoverSource reads a snapshot copy, never the live path", async () => {
    await stage("only.jsonl", NORMAL, new Date());
    const source = await discoverSource({ input: "auto", deps: deps() });
    expect(source.snapshotPath).not.toBe(source.originalPath);
    expect(await readFile(source.snapshotPath, "utf8")).toBe(NORMAL);
    await disposeSource(source);
    await expect(readFile(source.snapshotPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("activeSessionId resolves the active session exactly, ignoring newer files and ambiguity", async () => {
    const { warnings, logger } = silentLogger();
    const d: DiscoveryDeps = {
      ...deps(),
      logger,
      activeSessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    };
    await stage(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl",
      NORMAL,
      new Date("2026-07-07T10:00:00Z"),
    );
    await stage("newer-a.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    await stage("newer-b.jsonl", NORMAL, new Date("2026-07-07T20:01:00Z"));

    const source = await discoverSource({ input: "auto", deps: d });
    expect(
      source.originalPath?.endsWith("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl"),
    ).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("activeSessionId with no matching file warns and falls back to mtime discovery", async () => {
    const { warnings, logger } = silentLogger();
    const d: DiscoveryDeps = {
      ...deps(),
      logger,
      activeSessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    };
    await stage("old.jsonl", NORMAL, new Date("2026-07-07T10:00:00Z"));
    await stage("new.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));

    const source = await discoverSource({ input: "auto", deps: d });
    expect(source.originalPath?.endsWith("new.jsonl")).toBe(true);
    expect(warnings.some((w) => w.includes("CLAUDE_CODE_SESSION_ID"))).toBe(true);
  });

  it("activeSessionId may target a resumed wash clone (clone exclusion does not apply)", async () => {
    const d: DiscoveryDeps = {
      ...deps(),
      activeSessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    };
    await stage(
      "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl",
      CLONE,
      new Date("2026-07-07T10:00:00Z"),
    );
    await stage("other.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));

    const source = await discoverSource({ input: "auto", deps: d });
    expect(
      source.originalPath?.endsWith("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl"),
    ).toBe(true);
  });

  it("explicit --input path bypasses discovery but still snapshots", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wash-explicit-"));
    const explicit = join(dir, "explicit.jsonl");
    await writeFile(explicit, NORMAL);
    const source = await discoverSource({ input: explicit, deps: deps() });
    expect(source.originalPath).toBe(explicit);
    expect(source.snapshotPath).not.toBe(explicit);
    expect(await readFile(source.snapshotPath, "utf8")).toBe(NORMAL);
    await disposeSource(source);
    await rm(dir, { recursive: true, force: true });
  });
});
