import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PiEntry, PiMessage } from "../../src/pi/session.js";

const { open, output } = vi.hoisted(() => ({ open: vi.fn(), output: vi.fn() }));
vi.mock("node:fs", async (load) => ({
  ...(await load<typeof import("node:fs")>()),
  writeSync: output,
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  VERSION: "1.10.0",
  SessionManager: { open },
  getSelectListTheme: () => ({}),
}));
vi.mock("@earendil-works/pi-tui", () => ({
  decodeKittyPrintable: () => undefined,
  matchesKey: (input: string, key: string) => input === key,
  isKeyRepeat: () => false,
  visibleWidth: (text: string) =>
    [...new Intl.Segmenter().segment(text)].reduce(
      (width, { segment }) => width + (segment === "水" ? 2 : 1),
      0,
    ),
  Editor: class {
    text = "";
    setText(text: string) {
      this.text = text;
    }
    insertTextAtCursor(text: string) {
      this.text += text;
    }
    getExpandedText() {
      return this.text;
    }
    handleInput(text: string) {
      this.insertTextAtCursor(text);
    }
    render() {
      return ["Editor"];
    }
  },
}));

// Pi supplies the two peers when loading extensions. Typecheck the real entry point against
// those peers separately; here the host drives the actual component and command callbacks.
const extension = "../../packages/pi/extension.ts";
const { default: wash } = await import(extension);
const correction = "/literal  \n\n  next  \n";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const roots: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function history() {
  const entries: PiEntry[] = [];
  function add(id: string, message: PiMessage) {
    entries.push({ id, parentId: entries.at(-1)?.id ?? null, type: "message", message });
  }
  for (const turn of ["A", "B", "C", "discussion"]) {
    add("u" + turn, { role: "user", content: "Ask " + turn });
    if (turn === "B") {
      add("call", {
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "pair", name: "read" }],
      });
      add("result", { role: "toolResult", toolCallId: "pair", toolName: "read", isError: false });
    }
    add(turn, {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "Answer " + turn }],
    });
  }
  return entries;
}

type Component = { render(width: number): string[]; handleInput(data: string): void };
type Dialog = (
  tui: unknown,
  theme: unknown,
  keys: unknown,
  done: (value?: string) => void,
) => Component;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wash-pi-"));
  roots.push(root);
  const cwd = join(root, "work");
  const dir = join(root, "work sessions");
  mkdirSync(cwd);
  mkdirSync(dir);
  const file = join(dir, "source.jsonl");
  const target = join(dir, "fork.jsonl");
  writeFileSync(file, "synthetic source");
  writeFileSync(target, "synthetic target");
  const branch = history();
  const kept = structuredClone(branch.slice(0, 6));
  kept.push({ id: "init", parentId: "B", type: "message", message: { role: "system" } });
  const manager = (id: string, path: string, entries: PiEntry[]) => ({
    getCwd: () => cwd,
    getHeader: () => ({ id, cwd, version: 3, parentSession: id === "source" ? undefined : file }),
    getSessionId: () => id,
    getSessionDir: () => dir,
    getSessionFile: (): string | undefined => path,
    getLeafId: () => entries.at(-1)?.id,
    getBranch: () => entries,
    getEntries: vi.fn(() => {
      throw new Error("sibling");
    }),
    branch: vi.fn(() => {
      throw new Error("live branch");
    }),
  });
  const active = manager("source", file, branch);
  const replacement = manager("fork", target, kept);
  open.mockReturnValue({ getSessionId: () => "fork" });
  const pages: string[][] = [];
  const actions = [
    "Previous turn",
    "Previous turn",
    "Use this cut",
    paste(correction),
    "Fork and send",
  ];
  const notices: string[] = [];
  const terminal = { columns: 80, rows: 24 };
  const confirm = vi.fn();
  const ui = {
    notify: (text: string) => notices.push(text),
    custom: vi.fn(
      (make: Dialog) =>
        new Promise<string | undefined>((done) => {
          const keys = {
            matches: (data: string, key: string) => key === data,
            getKeys: () => ["Enter"],
          };
          const view = make({ terminal, requestRender() {} }, {}, keys, done);
          const render = () => view.render(terminal.columns);
          const page = render();
          pages.push(page);
          const action = page.includes("  Continue review") ? "Continue review" : actions.shift();
          if (!action) return done(undefined);
          if (action.startsWith("\x1b[200~")) {
            view.handleInput(action);
            view.handleInput("tui.input.submit");
            view.handleInput("escape"); // Cancel if unsafe input kept the editor open.
          } else if (action === "unseen") {
            view.handleInput("tui.select.down");
            view.handleInput("tui.select.confirm");
            view.handleInput("escape");
          } else if (action === "escape") view.handleInput(action);
          else {
            for (let i = 0; i < 5 && !render().includes("> " + action); i++)
              view.handleInput("tui.select.down");
            if (!render().includes("> " + action)) return done(undefined);
            if (action === "Fork and send") confirm();
            view.handleInput("tui.select.confirm");
          }
        }),
    ),
  };
  const base = {
    cwd,
    mode: "tui",
    hasUI: true,
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui,
  };
  const sent = vi.fn(async (text: string) => {
    kept.push({
      id: "sent",
      parentId: kept.at(-1)!.id,
      type: "message",
      message: { role: "user", content: [{ type: "text", text }] },
    });
  });
  const next = { ...base, sessionManager: replacement, sendUserMessage: sent };
  type Options = { position: string; withSession(rebound: typeof next): Promise<void> };
  let shutdown: (event: object, context: object) => void;
  let handler: (args: string, ctx: object) => Promise<void>;
  wash({
    registerCommand(name: string, command: { handler: typeof handler }) {
      expect(name).toBe("wash");
      handler = command.handler;
    },
    on(name: string, listener: typeof shutdown) {
      if (name === "session_shutdown") shutdown = listener;
    },
  });
  const switching = (targetSessionFile?: string) =>
    shutdown({ reason: "fork", targetSessionFile }, { ...base, sessionManager: active });
  const fork = vi.fn(async (_cut: string, opts: Options) => {
    switching(target);
    await opts.withSession(next);
    return { cancelled: false };
  });
  const ctx = { ...base, sessionManager: active, fork };
  const run = (args = "") => handler(args, ctx);
  return {
    run,
    ctx,
    ui,
    active,
    replacement,
    next,
    branch,
    kept,
    actions,
    terminal,
    switching,
    fork,
    sent,
    pages,
    notices,
    dir,
    file,
    target,
    root,
    confirm,
  };
}

describe("/wash", () => {
  it("reviews A/B including a closed tool pair, forks at B and sends literal D only on the fresh branch", async () => {
    const f = fixture();
    f.next.ui = { ...f.ui, notify: vi.fn(f.ui.notify) };
    await f.run();
    expect(f.fork, f.notices.join(" ")).toHaveBeenCalledExactlyOnceWith("B", {
      position: "at",
      withSession: expect.any(Function),
    });
    expect(f.active.getEntries).not.toHaveBeenCalled();
    expect(f.active.branch).not.toHaveBeenCalled();
    expect(f.sent).toHaveBeenCalledExactlyOnceWith(correction, { expandPromptTemplates: false });
    expect(f.branch).toEqual(history());
    expect(f.next.ui.notify).toHaveBeenLastCalledWith(
      "Correction observed once in Pi fork fork.",
      "warning",
    );
    const review = f.pages.flat().join("\n");
    expect(review).toContain('user "Ask B"');
    expect(review).toContain('assistant "Answer B"');
    expect(review).toContain('First omitted: user "Ask C"');
    expect(review).toContain('"/literal  "\n""\n"  next  "\n""');
    expect(review).toContain("normal permissions");
    expect(review).toContain("Compaction may preserve earlier reasoning");
    expect(review).toContain("Files and Git do not roll back");
  });

  it("pages every grapheme, labels wraps, and requires a fresh review after editing", async () => {
    const f = fixture();
    f.branch.splice(6);
    f.terminal.rows = 18;
    const text = `  ${"a".repeat(271)}\n${"é水".repeat(400)}  \n`;
    f.actions.splice(
      0,
      f.actions.length,
      "Use this cut",
      paste(text),
      "Edit",
      paste("last"),
      "Fork and send",
    );
    await f.run();
    const pages = f.pages.filter(([heading]) => heading.startsWith("Wash review"));
    expect(pages.length).toBeGreaterThan(4);
    expect(pages.filter((page) => page.includes("  Fork and send"))).toHaveLength(2);
    const rows = pages.flatMap((page) => page.slice(1, page.indexOf("")));
    expect(rows.some((row) => row.endsWith(" ↩"))).toBe(true);
    expect(rows.some((row) => row.startsWith("\u0301"))).toBe(false);
    const restored = rows.join("\n").replaceAll(" ↩\n", "");
    expect(restored).toContain("First omitted: none");
    expect(restored).toContain(
      text
        .split("\n")
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );
    expect(restored).toContain('"last"\nEnd of correction.');
    expect(f.confirm).toHaveBeenCalledTimes(1);
    expect(f.sent).toHaveBeenCalledExactlyOnceWith(text + "last", { expandPromptTemplates: false });
  });

  it.each(["escape", "unseen", "blank", "unsafe paste", "resize"])(
    "never forks on %s",
    async (action) => {
      const f = fixture();
      if (action === "resize") f.confirm.mockImplementation(() => process.stdout.emit("resize"));
      else if (action === "blank" || action === "unsafe paste")
        f.actions[3] = paste(action === "blank" ? "  \n" : "bad\x1b[2J");
      else f.actions[4] = action;
      await f.run();
      expect(f.fork).not.toHaveBeenCalled();
      expect(f.sent).not.toHaveBeenCalled();
    },
  );

  it("aborts overlapping review and removes listeners after interruption", async () => {
    const f = fixture();
    const count = process.stdout.listenerCount("resize");
    const pending = f.run();
    await f.run();
    process.stdout.emit("resize");
    await pending;
    expect(f.notices.join(" ")).toContain("already in progress");
    expect(f.fork).not.toHaveBeenCalled();
    expect(process.stdout.listenerCount("resize")).toBe(count);
  });

  it.each([
    "busy",
    "queued",
    "rpc",
    "unsaved",
    "empty",
    "missing directory",
    "workspace",
    "nested",
    "root",
    "alias",
    "source inside",
  ])("refuses %s before review or fork", async (condition) => {
    const f = fixture();
    const missing = join(f.root, "missing");
    const inside = join(f.ctx.cwd, "sessions");
    mkdirSync(inside);
    if (condition === "busy") f.ctx.isIdle = () => false;
    if (condition === "queued") f.ctx.hasPendingMessages = () => true;
    if (condition === "rpc") f.ctx.mode = "rpc";
    if (condition === "unsaved") f.active.getSessionFile = () => undefined;
    if (condition === "empty") writeFileSync(f.file, "");
    if (condition === "missing directory") f.active.getSessionDir = () => missing;
    if (condition === "workspace") f.active.getSessionDir = () => f.ctx.cwd;
    if (condition === "nested") f.active.getSessionDir = () => inside;
    if (condition === "root") {
      f.ctx.cwd = parse(f.root).root;
      f.active.getCwd = () => f.ctx.cwd;
      f.active.getHeader = () => ({
        id: "source",
        cwd: f.ctx.cwd,
        version: 3,
        parentSession: undefined,
      });
    }
    if (condition === "alias") {
      const alias = join(f.root, "alias");
      symlinkSync(inside, alias, "junction");
      f.active.getSessionDir = () => alias;
    }
    if (condition === "source inside") {
      writeFileSync(join(inside, "saved"), "synthetic");
      f.active.getSessionFile = () => join(inside, "saved");
    }
    await f.run();
    expect(f.ui.custom).not.toHaveBeenCalled();
    expect(f.fork).not.toHaveBeenCalled();
    expect(existsSync(missing)).toBe(false);
  });

  it.each(["branch", "leaf", "busy", "file", "directory", "workspace"])(
    "rejects intervening %s changes after review",
    async (change) => {
      const f = fixture();
      f.confirm.mockImplementation(() => {
        if (change === "branch") f.branch[0]!.message!.content = "changed in place";
        if (change === "leaf") f.active.getLeafId = () => "B";
        if (change === "busy") f.ctx.isIdle = () => false;
        if (change === "file") writeFileSync(f.file, "external append or replacement");
        if (change === "directory") f.active.getSessionDir = () => f.ctx.cwd;
        if (change === "workspace") f.ctx.cwd = f.root;
      });
      await f.run();
      expect(f.confirm).toHaveBeenCalledOnce();
      expect(f.fork).not.toHaveBeenCalled();
    },
  );

  it.each(["tool result", "error", "compaction", "context_edit"])(
    "offers only complete turns before an unsupported %s",
    async (problem) => {
      const f = fixture();
      if (problem === "tool result") f.branch[4]!.message!.toolCallId = "other";
      else if (problem === "error") f.branch[5]!.message!.stopReason = "error";
      else {
        // A summary or edit during a tool batch is not itself a legal cut.
        f.branch.splice(4, 0, {
          type: problem,
          id: "barrier",
          parentId: "call",
          firstKeptEntryId: "uA",
          targetId: "uA",
        });
        f.branch[5]!.parentId = "barrier";
      }
      await f.run();
      expect(f.pages[0]?.join(" ")).toContain('assistant "Answer A"');
      expect(f.fork).not.toHaveBeenCalled();
    },
  );

  it("keeps the cut before a later compaction and escapes untrusted omitted text", async () => {
    const f = fixture();
    f.branch[6] = { type: "compaction", parentId: "B", id: "uC", firstKeptEntryId: "uA" };
    Object.assign(f.branch[6], { summary: "unsafe\x1b[2J\nstatus" });
    f.actions.splice(0, 2);
    await f.run();
    expect(f.pages.flat().join(" ")).toContain(
      'First omitted: compaction "unsafe\\u001b[2J\\nstatus"',
    );
    expect(f.sent).toHaveBeenCalledOnce();
  });

  it.each(["parent", "duplicate", "orphan stop", "tool pending", "unanswered user"])(
    "blocks ambiguous or incomplete history: %s",
    async (problem) => {
      const f = fixture();
      if (problem === "parent") f.branch[1]!.parentId = "not-uA";
      if (problem === "duplicate") f.branch.at(-1)!.id = "B";
      if (problem === "orphan stop") f.branch[0]!.message!.role = "system";
      if (problem === "tool pending") f.branch[1]!.message = f.branch[3]!.message;
      if (problem === "unanswered user") f.branch[1]!.message = f.branch[2]!.message;
      await f.run();
      expect(f.ui.custom).not.toHaveBeenCalled();
      expect(f.fork).not.toHaveBeenCalled();
    },
  );

  it("reports a native veto without sending or inspecting a target", async () => {
    const f = fixture();
    f.fork.mockResolvedValue({ cancelled: true });
    await f.run();
    expect(f.sent).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(output).toHaveBeenCalledWith(1, expect.stringContaining("vetoed"));
  });

  it.each([true, false])(
    "keeps recovery visible through fatal rebind (target supplied: %s)",
    async (supplied) => {
      const f = fixture();
      const before = process.listeners("exit");
      let fatal = "";
      f.fork.mockImplementation(async () => {
        f.switching(supplied ? f.target : undefined);
        const onExit = process.listeners("exit").find((fn) => !before.includes(fn));
        onExit?.(1);
        fatal = String(output.mock.calls.at(-1)?.[1]);
        throw new Error("sensitive host diagnostic");
      });
      await f.run();
      expect(f.sent).not.toHaveBeenCalled();
      expect(process.listeners("exit")).toEqual(before);
      expect(fatal).toContain("Correction unsent");
      if (supplied) {
        expect(open).toHaveBeenCalledExactlyOnceWith(realpathSync.native(f.target));
        expect(fatal).toContain("pi --session fork --session-dir");
        expect(fatal).toContain(realpathSync.native(f.dir));
      } else expect(fatal).toContain("session picker");
      expect([f.notices, output.mock.calls].flat(2).join(" ")).not.toContain("sensitive");
    },
  );

  it.each([
    "original",
    "conflicting",
    "missing",
    "workspace",
    "file",
    "unsaved",
    "busy",
    "prefix",
    "intervening user",
    "context_edit",
  ])("does not send on %s replacement", async (problem) => {
    const f = fixture();
    if (problem === "original") f.replacement.getSessionId = () => "source";
    if (problem === "conflicting") open.mockReturnValue({ getSessionId: () => "other" });
    if (problem === "missing") f.replacement.getSessionId = () => "";
    if (problem === "workspace") f.next.cwd = f.root;
    if (problem === "file") f.replacement.getSessionFile = () => f.file;
    if (problem === "unsaved") f.replacement.getSessionFile = () => undefined;
    if (problem === "busy") f.next.isIdle = () => false;
    if (problem === "prefix") f.kept[0]!.message!.content = "different";
    if (problem === "intervening user") f.kept.at(-1)!.message!.role = "user";
    if (problem === "context_edit") f.kept.at(-1)!.type = "context_edit";
    await f.run();
    expect(f.fork).toHaveBeenCalledOnce();
    expect(f.sent).not.toHaveBeenCalled();
    expect(f.notices.at(-1)).toContain("Correction unsent");
    if (problem === "conflicting") {
      expect(f.notices.at(-1)).toMatch(/unverified/i);
      expect(f.notices.at(-1)).toContain("other");
      expect(f.notices.at(-1)).toMatch(/\bfork\b/);
      expect(f.notices.at(-1)).toContain("Inspect native history");
      expect(f.notices.join(" ")).not.toContain("pi --session ");
    } else expect(f.notices.at(-1)).toContain("pi --session fork");
  });

  it("never opens a shutdown target inside the workspace", async () => {
    const f = fixture();
    const unsafe = join(f.ctx.cwd, "target");
    writeFileSync(unsafe, "synthetic");
    f.fork.mockImplementation(async (_cut, { withSession }) => {
      f.switching(unsafe);
      await withSession(f.next);
      return { cancelled: false };
    });
    await f.run();
    expect(f.fork).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    expect(f.sent).not.toHaveBeenCalled();
    expect(f.notices.at(-1)).toContain("session picker");
  });

  it("announces the ID before sending with a relative custom directory and a separate saved source", async () => {
    const f = fixture();
    const elsewhere = join(f.root, "elsewhere.jsonl");
    writeFileSync(elsewhere, "synthetic");
    f.active.getSessionFile = () => relative(process.cwd(), elsewhere);
    f.active.getSessionDir = () => relative(process.cwd(), f.dir);
    f.replacement.getHeader = () => ({
      id: "fork",
      cwd: f.ctx.cwd,
      version: 3,
      parentSession: elsewhere,
    });
    let notice = "";
    f.sent.mockImplementation(async () => {
      notice = f.notices.join(" ");
    });
    await f.run();
    expect(notice).toContain("pi --session fork --session-dir");
    expect(notice).toContain(realpathSync.native(f.dir));
  });

  it("uses a fresh context, learns a missing shutdown target, and never sends twice", async () => {
    const f = fixture();
    const stale = vi.fn(() => {
      throw new Error("stale");
    });
    f.fork.mockImplementation(async (_cut, { withSession }) => {
      f.switching();
      for (const key of ["sessionManager", "ui", "cwd"])
        Object.defineProperty(f.ctx, key, { get: stale });
      await withSession(f.next);
      await withSession(f.next);
      return { cancelled: false };
    });
    await f.run();
    expect(open).not.toHaveBeenCalled();
    expect(stale).not.toHaveBeenCalled();
    expect(f.sent).toHaveBeenCalledOnce();
    expect(f.notices.join(" ")).toContain("pi --session fork");
  });

  it.each([
    "handled",
    "delayed",
    "transformed",
    "duplicate",
    "image",
    "throw",
    "throw after append",
  ])("reports %s delivery as uncertain without retry or raw host errors", async (mode) => {
    const f = fixture();
    const user = {
      type: "message",
      id: "D",
      parentId: "init",
      message: { role: "user", content: correction },
    };
    f.sent.mockImplementation(async () => {
      if (mode === "transformed")
        f.kept.push({ ...user, message: { role: "user", content: correction.trim() } });
      if (mode === "duplicate") f.kept.push(user, { ...user, id: "D2", parentId: "D" });
      if (mode === "image")
        f.kept.push({
          ...user,
          message: {
            role: "user",
            content: [{ type: "text", text: correction }, { type: "image" }],
          },
        });
      if (mode === "throw after append") f.kept.push(user);
      if (mode.startsWith("throw")) throw new Error("sensitive host diagnostic");
    });
    await f.run();
    if (mode === "delayed") f.kept.push(user);
    expect(f.sent).toHaveBeenCalledOnce();
    expect(f.notices.at(-1)).toMatch(
      /uncertain.*Inspect native history first.*Do not resend.*pi --session fork/,
    );
    expect(f.notices.join(" ")).not.toMatch(/observed once|sensitive|literal/);
  });

  it("counts the exact user addition even when the assistant fails", async () => {
    const f = fixture();
    f.sent.mockImplementation(async () => {
      f.kept.push(
        {
          id: "D",
          parentId: "init",
          type: "message",
          message: { role: "user", content: correction },
        },
        {
          id: "error",
          parentId: "D",
          type: "message",
          message: { role: "assistant", stopReason: "error" },
        },
      );
    });
    await f.run();
    expect(f.notices.at(-1)).toContain("observed once");
  });
});
