import { createHash } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPiWash } from "../../src/pi/command.js";
import { finishPiWash } from "../../src/pi/publish.js";
import type { PiEntry, PiSession } from "../../src/pi/session.js";
import { commitNativeSuccessAudit } from "../../src/wash-audit/index.js";
import { digestPrivateFile, resolvePrivateDirectory } from "../../src/private-state/index.js";

// The test sandbox is a Git worktree. Keep real storage checks in validation tests
// and installed smoke; here exercise the actual native publication/audit orchestration.
vi.mock("../../src/private-state/index.js", () => ({
  resolvePrivateDirectory: vi.fn(async (path: string, { create = false } = {}) => {
    if (create) await mkdir(path, { recursive: true, mode: 0o700 });
    return realpath(path);
  }),
  digestPrivateFile: vi.fn(async (_dir: string, path: string) => {
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  }),
}));
vi.mock("../../src/pi/publish.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/pi/publish.js")>();
  return { ...actual, finishPiWash: vi.fn(actual.finishPiWash) };
});

vi.mock("../../src/wash-audit/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/wash-audit/index.js")>();
  return { ...actual, commitNativeSuccessAudit: vi.fn(actual.commitNativeSuccessAudit) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(amend?: (entries: (PiEntry & { label?: string })[]) => void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "wash-pi-review-")));
  roots.push(root);
  const [cwd, agent, dir] = ["workspace", "agent", "sessions ' test"].map((name) =>
    join(root, name),
  ) as [string, string, string];
  for (const path of [cwd, agent, dir]) await mkdir(path, { mode: 0o700 });
  const audit = join(agent, "wash-audits");
  const stage = join(agent, "wash-stage");
  const path = join(dir, "source.jsonl");
  const header = { type: "session", version: 3, id: "source-id", cwd };
  const entries: PiEntry[] = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      message: { role: "user", content: "Retained user" },
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      message: { role: "assistant", content: "Retained answer" },
    },
    {
      id: "a2",
      parentId: "u1",
      type: "message",
      message: { role: "assistant", content: "Sibling decoy" },
    },
    {
      id: "u2",
      parentId: "a1",
      type: "message",
      message: { role: "user", content: "Omitted turn" },
    },
  ];
  amend?.(entries);
  const jsonl = (parts: unknown[]) => parts.map((part) => JSON.stringify(part)).join("\n") + "\n";
  const original = jsonl([header, ...entries]);
  await writeFile(path, original);
  function native(parts: unknown[], filename?: string, sessionDir = dir): PiSession {
    let current = parts[0] as typeof header;
    let records = parts.slice(1) as PiEntry[];
    let leaf = records.at(-1)?.id ?? "";
    return {
      getSessionFile: () => filename,
      getSessionId: () => current.id,
      getSessionDir: () => sessionDir,
      getLeafId: () => leaf,
      getHeader: () => current,
      getEntries: () => records,
      getBranch(at = leaf) {
        const branch: PiEntry[] = [];
        let item = records.find(({ id }) => id === at);
        while (item) {
          branch.unshift(item);
          const parent = item.parentId;
          item = records.find(({ id }) => id === parent);
        }
        return branch;
      },
      branch(at) {
        leaf = at;
      },
      buildSessionContext() {
        return {
          messages: this.getBranch().flatMap((entry) => (entry.message ? [entry.message] : [])),
          thinkingLevel: "off",
          model: null,
        };
      },
      buildSessionProjection() {
        return { ...this.buildSessionContext(), entries: [] };
      },
      createBranchedSession(at) {
        const parentSession = filename;
        filename = join(sessionDir, "clone.jsonl");
        current = Object.assign({ ...current, id: "clone-id" }, { parentSession });
        records = [...this.getBranch(at)];
        leaf = at;
        writeFileSync(filename, jsonl([current, ...records]), { flag: "wx", mode: 0o600 });
        return filename;
      },
      appendMessage(message) {
        const correction = { id: "tail", parentId: leaf, type: "message", message };
        records.push(correction);
        appendFileSync(filename!, jsonl([correction]));
        leaf = correction.id;
        return leaf;
      },
    };
  }
  const open = (file: string, sessionDir?: string) =>
    native(
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      file,
      sessionDir,
    );
  const active = open(path);
  const assertUnchanged = async () => expect(await readFile(path, "utf8")).toBe(original);
  const message = "  Réviser 水  \n\nKeep this line.  ";
  const prompts: string[] = [];
  const notices: string[] = [];
  const edits = [message];
  const prefills: string[] = [];
  let finalChoice = "Approve exact plan and publish";
  let columns = 100;
  let tools = false;
  let action: (() => void | Promise<void>) | undefined;
  const host = {
    open,
    inMemory: (_cwd: string, entries: unknown[]) => native(entries),
    agentDir: agent,
    version: "1.6.0",
    loadPublication: () => import("../../src/pi/publish.js"),
    canPublish: () => !tools,
    terminal: () => ({ columns, rows: 28 }),
  };
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd,
    sessionManager: active,
    isIdle: () => true,
    ui: {
      visibleWidth: (text: string) => [...text].length,
      showCorrection: vi.fn(async (_text: string, _options: { signal: AbortSignal }) => {}),
      async select(body: string | readonly string[], choices: string[]) {
        const title = typeof body === "string" ? body : body.join("\n");
        prompts.push(title);
        if (title.startsWith("Wash legal cut")) return "Use this cut";
        if (title.startsWith("Wash workspace review")) return "Edit full correction";
        if (title.startsWith("Wash plan")) return "Continue preview";
        expect(choices[0]).toBe("Cancel Wash");
        await action?.();
        return choices.includes(finalChoice) ? finalChoice : "Cancel Wash";
      },
      async editor(_title: string, initial: string) {
        prefills.push(initial);
        return edits.shift();
      },
      notify(text: string) {
        notices.push(text);
      },
    },
  };
  const controller = new AbortController();
  return {
    run: () => runPiWash("--entry a1", ctx, host, controller.signal),
    abort: () => controller.abort(),
    path,
    dir,
    audit,
    stage,
    ctx,
    host,
    active,
    original,
    message,
    edits,
    prefills,
    prompts,
    notices,
    assertUnchanged,
    beforeFinal(fn: typeof action) {
      action = fn;
    },
    columns(value: number) {
      columns = value;
    },
    enableTools() {
      tools = true;
    },
    cancel() {
      finalChoice = "Cancel Wash";
    },
    manualCopy() {
      finalChoice = "Show correction for manual copy";
    },
  };
}

describe("Pi offline manual publication", () => {
  it("never offers publication or writes artifacts without the development loader", async () => {
    const f = await fixture();
    const previewHost = { ...f.host, loadPublication: undefined };
    await runPiWash("--entry a1", f.ctx, previewHost, new AbortController().signal);
    expect(f.prompts.find((body) => body.startsWith("Wash workspace review"))).toContain(
      "Git status unknown.",
    );
    expect(f.prompts.at(-1)).toContain("publication is unavailable");
    expect(f.ctx.ui.showCorrection).not.toHaveBeenCalled();
    expect(finishPiWash).not.toHaveBeenCalled();
    await f.assertUnchanged();
    await expect(readdir(f.stage)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(f.audit)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("shows only the exact draft on explicit local handoff and rechecks freshness", async () => {
    const f = await fixture();
    const previewHost = { ...f.host, loadPublication: undefined };
    f.manualCopy();
    await runPiWash("--entry a1", f.ctx, previewHost, new AbortController().signal);
    expect(f.ctx.ui.showCorrection).toHaveBeenCalledExactlyOnceWith(f.message, expect.any(Object));
    f.edits.push(f.message);
    f.beforeFinal(() => f.columns(95));
    await expect(
      runPiWash("--entry a1", f.ctx, previewHost, new AbortController().signal),
    ).rejects.toThrow(/terminal changed/);
    expect(f.ctx.ui.showCorrection).toHaveBeenCalledTimes(1);
    expect(finishPiWash).not.toHaveBeenCalled();
    await f.assertUnchanged();
  });

  it("dismisses the exact copy view when the live branch changes without a file write", async () => {
    const f = await fixture();
    f.manualCopy();
    f.ctx.ui.showCorrection.mockImplementationOnce(async (_text, { signal }) => {
      const dismissed = once(signal, "abort");
      f.active.branch("a2");
      await dismissed;
    });
    await runPiWash(
      "--entry a1",
      f.ctx,
      { ...f.host, loadPublication: undefined },
      new AbortController().signal,
    );
    expect(f.notices.at(-1)).toBe("Wash source changed. Run /wash to review again.");
    expect(finishPiWash).not.toHaveBeenCalled();
    await f.assertUnchanged();
  });

  it("retains a safe draft when a single grapheme cannot fit the viewport", async () => {
    const f = await fixture();
    const wideGrapheme = "क" + "ः".repeat(110);
    f.edits.unshift(wideGrapheme);
    f.cancel();
    await f.run();
    expect(f.prefills).toEqual(["", wideGrapheme]);
    expect(f.notices).toContainEqual(expect.stringContaining("cannot fit the exact plan"));
    expect(finishPiWash).not.toHaveBeenCalled();
  });

  it("delivers the exact user-authored preview, publishes v2, and cannot reuse its callback", async () => {
    const f = await fixture();
    f.edits.unshift("\x1b[2J");
    await f.run();
    expect(f.prompts[0]).toContain('Last retained (effective): assistant "Retained answer"');
    expect(f.prompts[0]).toContain('First omitted (saved): user "Omitted turn"');
    const preview = f.prompts.filter((title) => title.startsWith("Wash plan")).join("\n");
    for (const line of f.message.split("\n")) expect(preview).toContain(JSON.stringify(line));
    expect(preview).not.toContain("Git status");
    const files = await readdir(f.audit);
    expect(files).toHaveLength(1);
    const binding = JSON.parse(await readFile(join(f.audit, files[0]!), "utf8"));
    const clone = join(f.dir, "clone.jsonl");
    expect(binding).toMatchObject({
      version: 2,
      clone_id: "clone-id",
      cut: { id: "a1" },
      clone_sha256_at_publication: createHash("sha256")
        .update(await readFile(clone))
        .digest("hex"),
    });
    expect(f.host.open(clone).buildSessionContext().messages.at(-1)?.content).toBe(f.message);
    expect(JSON.parse((await readFile(clone, "utf8")).split("\n")[0]!)).not.toHaveProperty(
      "parentSession",
    );
    expect(
      vi.mocked(resolvePrivateDirectory).mock.calls.every(([, opts]) => opts?.trustedSystemGit),
    ).toBe(true);
    expect(f.notices.at(-1)).toMatch(
      /Resume: cd .* && pi --session-dir .*'\\''.* --session clone-id/,
    );
    expect(await readdir(f.stage)).toEqual([]);
    await f.assertUnchanged();
    const [input] = vi.mocked(finishPiWash).mock.calls[0]!;
    await expect(finishPiWash(input)).rejects.toThrow(/already used/);
    expect(await readdir(f.audit)).toEqual(files);
  });

  it.each(["preview", "cancel", "resize", "branch", "append", "tools", "workspace"])(
    "refuses %s without staging or publishing",
    async (kind) => {
      const f = await fixture();
      if (kind === "preview") f.enableTools();
      if (kind === "cancel") f.cancel();
      if (kind === "resize") f.beforeFinal(() => f.columns(95));
      if (kind === "branch") f.beforeFinal(() => f.active.branch("a2"));
      if (kind === "append") f.beforeFinal(() => appendFileSync(f.path, "\n"));
      if (kind === "tools") f.beforeFinal(() => f.enableTools());
      if (kind === "workspace") f.ctx.cwd = f.dir;
      if (["preview", "cancel"].includes(kind)) await f.run();
      else await expect(f.run()).rejects.toThrow(/changed|workspace/);
      await expect(readdir(f.audit)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readdir(f.stage)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(f.dir)).toEqual([basename(f.path)]);
      expect(f.notices.join("\n")).not.toContain("Resume:");
      if (kind !== "append") await f.assertUnchanged();
    },
  );

  it.each(["host error field", "sibling label"])(
    "does not offer publication with a persisted %s",
    async (kind) => {
      const f = await fixture((entries) => {
        if (kind === "host error field")
          Object.assign(entries[2]!.message!, { errorMessage: "fixture\x1b[2J" });
        else
          entries.splice(3, 0, {
            id: "discarded-label",
            parentId: "a2",
            type: "label",
            targetId: "a1",
            label: "discarded",
          });
      });
      await f.run();
      expect(f.prompts.at(-1)).toMatch(/publication is unavailable/);
      expect(f.notices.join("\n")).toMatch(
        kind === "sibling label" ? /session-wide labels/ : /saved Pi fields/,
      );
      expect(f.notices.join("\n")).not.toMatch(/Resume:|\x1b/);
      expect(await readdir(f.dir)).toEqual([basename(f.path)]);
      await expect(readdir(f.stage)).rejects.toMatchObject({ code: "ENOENT" });
      await f.assertUnchanged();
    },
  );

  it.each(["source", "profile", "abort", "resize"])(
    "rolls back when %s changes during audit staging",
    async (kind) => {
      const f = await fixture();
      const mocked = vi.mocked(digestPrivateFile);
      const digest = mocked.getMockImplementation()!;
      let auditChecks = 0;
      mocked.mockImplementation(async (dir, path) => {
        const hash = await digest(dir, path);
        if (dir === f.dir && ++auditChecks === 3) {
          // Publication readback, initial audit readback, then the final audit digest.
          if (kind === "source") appendFileSync(f.path, "\n");
          if (kind === "profile") f.enableTools();
          if (kind === "abort") f.abort();
          if (kind === "resize") f.columns(95);
        }
        return hash;
      });
      await expect(f.run()).rejects.toThrow(/clone was rolled back|source changed/);
      expect(auditChecks).toBeGreaterThanOrEqual(3);
      expect(await readdir(f.dir)).toEqual([basename(f.path)]);
      expect(await readdir(f.audit)).toEqual([]);
      expect(await readdir(f.stage)).toEqual([]);
      expect(f.notices.join("\n")).not.toContain("Resume:");
    },
  );

  it("keeps the committed clone and audit but suppresses handoff on interruption after commit", async () => {
    const f = await fixture();
    const mocked = vi.mocked(commitNativeSuccessAudit);
    const commit = mocked.getMockImplementation()!;
    mocked.mockImplementationOnce(async (...args) => {
      const path = await commit(...args);
      f.abort();
      return path;
    });
    await f.run();
    expect(f.notices.at(-1)).toMatch(/committed, but resume handoff was suppressed/);
    expect(f.notices.join("\n")).not.toContain("Resume:");
    expect(await readdir(f.dir)).toContain("clone.jsonl");
    expect(await readdir(f.audit)).toHaveLength(1);
    expect(await readdir(f.stage)).toEqual([]);
    await f.assertUnchanged();
  });

  it("never overwrites an existing clone filename", async () => {
    const f = await fixture();
    await writeFile(join(f.dir, "clone.jsonl"), "different owner");
    await expect(f.run()).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(join(f.dir, "clone.jsonl"), "utf8")).toBe("different owner");
    expect(await readdir(f.stage)).toEqual([]);
    expect(f.notices.join("\n")).not.toContain("Resume:");
  });

  it("rolls back the unchanged clone when its audit cannot commit", async () => {
    const f = await fixture();
    await writeFile(f.audit, "unrelated audit path");
    await expect(f.run()).rejects.toThrow(/clone was rolled back/);
    expect(await readdir(f.dir)).toEqual([basename(f.path)]);
    expect(await readFile(f.audit, "utf8")).toBe("unrelated audit path");
    expect(await readdir(f.stage)).toEqual([]);
    expect(f.notices.join("\n")).not.toContain("Resume:");
    await f.assertUnchanged();
  });
});
