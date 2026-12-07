import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readFile,
  readdir,
  realpath,
  lstat,
  link,
  symlink,
  utimes,
} from "node:fs/promises";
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

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    realpath: vi.fn(actual.realpath),
    lstat: vi.fn(actual.lstat),
  };
});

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
    expect(normalizeSessionId("session_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")).toBe(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
  });

  it("passes a bare UUID through unchanged", () => {
    expect(normalizeSessionId("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")).toBe(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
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
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(realpath).mockImplementation(actual.realpath);
    vi.mocked(lstat).mockImplementation(actual.lstat);
    await rm(home, { recursive: true, force: true });
  });

  async function stage(
    name: string,
    content: string,
    mtime: Date,
    sessionCwd = cwd,
  ): Promise<string> {
    const dir = resolveProjectSessionDir(sessionCwd, home);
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
    await writeFile(
      join(washes, manifest),
      JSON.stringify({
        whitewashed_session: { session_id: "some-other-session" },
      }),
    );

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

  it.each([
    "../../../../tmp/private",
    "aaaaaaaa/bbbb-4ccc-8ddd-eeeeeeeeeeee",
    "C:\\tmp\\private",
    "\\\\server\\share\\private",
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee\nforged-log-line",
    "not-a-uuid",
  ])(
    "rejects an invalid active session ID before lookup or logging: %s",
    async (activeSessionId) => {
      const messages: string[] = [];
      await stage(
        "10000000-0000-4000-8000-000000000001.jsonl",
        NORMAL,
        new Date("2026-07-07T20:00:00Z"),
      );

      await expect(
        discoverSource({
          input: "auto",
          deps: {
            ...deps(),
            activeSessionId,
            logger: {
              info(message) {
                messages.push(message);
              },
              warn(message) {
                messages.push(message);
              },
              error(message) {
                messages.push(message);
              },
            },
          },
        }),
      ).rejects.toThrow("canonical UUID");
      expect(messages.join("\n")).not.toContain(activeSessionId);
    },
  );

  it("activeSessionId resolves the active session exactly, ignoring newer files and ambiguity", async () => {
    const { warnings, logger } = silentLogger();
    const d: DiscoveryDeps = {
      ...deps(),
      logger,
      activeSessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    };
    await stage(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl",
      NORMAL,
      new Date("2026-07-07T10:00:00Z"),
    );
    await stage("newer-a.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    await stage("newer-b.jsonl", NORMAL, new Date("2026-07-07T20:01:00Z"));

    const source = await discoverSource({ input: "auto", deps: d });
    expect(source.originalPath?.endsWith("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl")).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("resolves the active session from a filesystem-proven 8.3-style root alias", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const activePath = await stage(`${activeId}.jsonl`, NORMAL, new Date(), alias);
    const d: DiscoveryDeps = {
      ...deps(),
      activeSessionId: activeId,
      sessionRoots: [alias],
    };

    const source = await discoverSource({ input: "auto", deps: d });
    expect(source.originalPath).toBe(activePath);
  });

  it("preserves newest-session fallback across proven equivalent root spellings", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    await stage("old.jsonl", NORMAL, new Date("2026-07-07T10:00:00Z"));
    const newest = await stage("new.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"), alias);

    const source = await discoverSource({
      input: "auto",
      deps: { ...deps(), sessionRoots: [alias] },
    });
    expect(source.originalPath).toBe(newest);
  });

  it("fails closed when an equivalent root spelling cannot be realpathed", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await stage(`${activeId}.jsonl`, NORMAL, new Date("2026-07-07T10:00:00Z"), alias);
    await stage("fallback.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(realpath).mockImplementation(async (path) => {
      if (path === alias)
        throw Object.assign(new Error("fixture access failure"), { code: "EACCES" });
      return actual.realpath(path);
    });

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId, sessionRoots: [alias] },
      }),
    ).rejects.toThrow("root spelling could not be verified");
  });

  it("fails closed when a project session directory cannot be inspected", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await stage(`${activeId}.jsonl`, NORMAL, new Date("2026-07-07T10:00:00Z"), alias);
    await stage("fallback.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    const aliasSessionDir = resolveProjectSessionDir(alias, home);
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(lstat).mockImplementation(async (path) => {
      if (path === aliasSessionDir) {
        throw Object.assign(new Error("fixture I/O failure"), { code: "EIO" });
      }
      return actual.lstat(path);
    });

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId, sessionRoots: [alias] },
      }),
    ).rejects.toThrow("project session path could not be inspected");
  });

  it("fails closed when an active session candidate cannot be inspected", async () => {
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const activePath = await stage(`${activeId}.jsonl`, NORMAL, new Date("2026-07-07T10:00:00Z"));
    await stage("fallback.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    vi.mocked(lstat).mockImplementation(async (path) => {
      if (path === activePath) {
        throw Object.assign(new Error("fixture I/O failure"), { code: "EIO" });
      }
      return actual.lstat(path);
    });

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId },
      }),
    ).rejects.toThrow("session candidate could not be inspected");
  });

  it("deduplicates equivalent project-session directories before active lookup", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const activePath = await stage(`${activeId}.jsonl`, NORMAL, new Date(), cwd);
    await symlink(
      resolveProjectSessionDir(cwd, home),
      resolveProjectSessionDir(alias, home),
      process.platform === "win32" ? "junction" : "dir",
    );

    const source = await discoverSource({
      input: "auto",
      deps: { ...deps(), activeSessionId: activeId, sessionRoots: [alias] },
    });
    expect(source.originalPath).toBe(activePath);
  });

  it("rejects a session-directory alias that escapes the authorized computed keys", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const escaped = join(home, "escaped-sessions");
    await mkdir(escaped);
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await writeFile(join(escaped, `${activeId}.jsonl`), NORMAL);
    await mkdir(join(home, ".claude", "projects"), { recursive: true });
    await symlink(
      escaped,
      resolveProjectSessionDir(alias, home),
      process.platform === "win32" ? "junction" : "dir",
    );

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId, sessionRoots: [alias] },
      }),
    ).rejects.toThrow("alias escapes");
  });

  it.each(["symlink", "directory"])("rejects a %s active session source", async (sourceKind) => {
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const sessionDir = resolveProjectSessionDir(cwd, home);
    await mkdir(sessionDir, { recursive: true });
    const activePath = join(sessionDir, `${activeId}.jsonl`);
    if (sourceKind === "symlink") {
      const outside = join(home, "outside.jsonl");
      await writeFile(outside, NORMAL);
      await symlink(outside, activePath, "file");
    } else {
      await mkdir(activePath);
    }

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId },
      }),
    ).rejects.toThrow("regular file");
  });

  it("deduplicates proven same-file aliases during fallback discovery", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const sessionId = "10000000-0000-4000-8000-000000000001";
    const original = await stage(`${sessionId}.jsonl`, NORMAL, new Date());
    const aliasDir = resolveProjectSessionDir(alias, home);
    await mkdir(aliasDir, { recursive: true });
    await link(original, join(aliasDir, `${sessionId}.jsonl`));

    const source = await discoverSource({
      input: "auto",
      deps: { ...deps(), sessionRoots: [alias] },
    });
    expect(source.originalPath).toBe(original);
  });

  it("rejects distinct fallback files claiming the same session ID", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const sessionId = "10000000-0000-4000-8000-000000000001";
    await stage(`${sessionId}.jsonl`, NORMAL, new Date(), cwd);
    await stage(`${sessionId}.jsonl`, WASH_DISCUSSED, new Date(), alias);

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), sessionRoots: [alias] },
      }),
    ).rejects.toThrow("distinct files claim the same session ID");
  });

  it("fails closed when equivalent root spellings contain conflicting active files", async () => {
    const alias = join(home, "WASHRO~1");
    await symlink(cwd, alias, process.platform === "win32" ? "junction" : "dir");
    const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await stage(`${activeId}.jsonl`, NORMAL, new Date(), cwd);
    await stage(`${activeId}.jsonl`, WASH_DISCUSSED, new Date(), alias);

    await expect(
      discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId, sessionRoots: [alias] },
      }),
    ).rejects.toThrow("distinct files claim the same session ID");
  });

  it.each(["distinct", "unavailable"])(
    "rejects an %s root spelling that is not physically equivalent",
    async (kind) => {
      const candidate = join(home, kind === "distinct" ? "other-project" : "missing-project");
      if (kind === "distinct") await mkdir(candidate);
      const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      await stage(`${activeId}.jsonl`, NORMAL, new Date(), candidate);

      await expect(
        discoverSource({
          input: "auto",
          deps: { ...deps(), activeSessionId: activeId, sessionRoots: [candidate] },
        }),
      ).rejects.toThrow("no session JSONL found");
    },
  );

  it.skipIf(process.platform !== "win32")(
    "accepts drive-letter case and separator variants only after physical proof",
    async () => {
      expect(cwd).toMatch(/^[A-Za-z]:[\\/]/);
      const drive = cwd[0]!;
      const alternateDrive =
        drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase();
      const variant = `${alternateDrive}:${cwd.slice(2).replaceAll("\\", "/")}`;
      const activeId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      await stage(`${activeId}.jsonl`, NORMAL, new Date(), variant);

      const source = await discoverSource({
        input: "auto",
        deps: { ...deps(), activeSessionId: activeId, sessionRoots: [variant] },
      });
      expect(source.originalPath?.endsWith(`${activeId}.jsonl`)).toBe(true);
      expect(await readFile(source.originalPath!, "utf8")).toBe(NORMAL);
    },
  );

  it("activeSessionId with no matching file warns and falls back to mtime discovery", async () => {
    const { warnings, logger } = silentLogger();
    const d: DiscoveryDeps = {
      ...deps(),
      logger,
      activeSessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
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
      activeSessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    };
    await stage(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl",
      CLONE,
      new Date("2026-07-07T10:00:00Z"),
    );
    await stage("other.jsonl", NORMAL, new Date("2026-07-07T20:00:00Z"));

    const source = await discoverSource({ input: "auto", deps: d });
    expect(source.originalPath?.endsWith("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl")).toBe(true);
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
