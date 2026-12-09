import { mkdtemp, mkdir, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  layoutRows,
  reviewHeight,
  runPiWash,
  safeReview,
  type PiCommand,
} from "../../src/pi/command.js";
import type { PiEntry, PiMessage, PiSession } from "../../src/pi/session.js";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});

const checkout = process.cwd();
const fixtureKey = Symbol.for("wash.pi.extension.fixture");
const roots: string[] = [];
const restore: (() => void)[] = [];

interface Profile {
  version: unknown;
  packageName: unknown;
  packageVersion: unknown;
  platform: unknown;
  argv: string[];
  execArgv: string[];
  env: Record<string, string | undefined>;
  stdinTTY: unknown;
  stdoutTTY: unknown;
  stderrTTY: unknown;
  stdinReadableEnded: unknown;
  stdinDestroyed: unknown;
  stdoutDestroyed: unknown;
  stderrDestroyed: unknown;
  columns: unknown;
  rows: unknown;
  mode: unknown;
  hasUI: unknown;
  hasIdle: boolean;
  idle: unknown;
  hasActiveTools: boolean;
  activeTools: unknown;
  activeToolsThrows: boolean;
  hasSettings: boolean;
  settings: unknown;
  settingsThrows: boolean;
  hasSessionId: boolean;
  sessionId: unknown;
  sessionIdThrows: boolean;
  hasSessionDir: boolean;
  sessionDir: unknown;
  sessionDirThrows: boolean;
  commandCwd: string;
}

interface Paths {
  root: string;
  sdk: string;
  cwd: string;
  sessionDir: string;
  sessionId: string;
  cli: string;
  fakeCli: string;
  wrongCli: string;
  extension: string;
}

interface RuntimeState {
  version: unknown;
  runCalls: unknown[][];
  runImplementation?: (...args: unknown[]) => Promise<void>;
  reviewUICalls: number;
  identityReads: string[];
  sourceReads: string[];
  notifications: { text: string; kind: unknown }[];
}

type Amend = (profile: Profile, paths: Paths) => void;
type Command = { handler(args: string, ctx: Record<string, unknown>): Promise<void> };

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(open).mockReset();
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  Reflect.deleteProperty(globalThis, fixtureKey);
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function stubProperty(target: object, property: PropertyKey, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(target, property);
  Object.defineProperty(target, property, { configurable: true, value });
  restore.push(() => {
    if (descriptor) Object.defineProperty(target, property, descriptor);
    else Reflect.deleteProperty(target, property);
  });
}

function stubEnv(name: string, value: string | undefined) {
  const had = Object.hasOwn(process.env, name);
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restore.push(() => {
    if (had) process.env[name] = previous;
    else delete process.env[name];
  });
}

async function fixture(amend: Amend = () => {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "wash-pi-extension-")));
  roots.push(root);
  const sdk = join(root, "sdk");
  const cwd = join(root, "workspace");
  const sessionDir = join(root, "sessions");
  const cli = join(sdk, "dist", "bundle", "cli.js");
  const fakeCli = join(root, "fake-sdk", "dist", "bundle", "cli.js");
  const wrongCli = join(root, "wrong-sdk", "dist", "bundle", "cli.js");
  const extension = join(root, "extension.mjs");
  await Promise.all([
    mkdir(cwd),
    mkdir(sessionDir),
    mkdir(join(sdk, "dist", "bundle"), { recursive: true }),
    mkdir(join(root, "fake-sdk", "dist", "bundle"), { recursive: true }),
    mkdir(join(root, "wrong-sdk", "dist", "bundle"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(cli, "// synthetic Pi CLI\n"),
    writeFile(fakeCli, "// suffix-compatible synthetic CLI\n"),
    writeFile(wrongCli, "// wrong-version synthetic CLI\n"),
  ]);

  const paths: Paths = {
    root,
    sdk,
    cwd,
    sessionDir,
    sessionId: "synthetic-session",
    cli,
    fakeCli,
    wrongCli,
    extension,
  };
  const flags = [
    "--no-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-approve",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--offline",
  ];
  const profile: Profile = {
    version: "1.6.0",
    packageName: "@earendil-works/pi-coding-agent",
    packageVersion: "1.6.0",
    platform: "darwin",
    argv: [
      process.execPath,
      cli,
      ...flags,
      "-e",
      extension,
      "--session-dir",
      sessionDir,
      "--session",
      paths.sessionId,
    ],
    execArgv: [],
    env: {
      NODE_OPTIONS: undefined,
      PI_PACKAGE_DIR: undefined,
      PI_CODING_AGENT_SESSION_DIR: undefined,
      PI_TUI_WRITE_LOG: undefined,
      PI_TUI_DEBUG: undefined,
      PI_TUI_DEBUG_REDRAW: undefined,
      SSH_CLIENT: undefined,
      SSH_CONNECTION: undefined,
      SSH_TTY: undefined,
      MOSH_CONNECTION: undefined,
    },
    stdinTTY: true,
    stdoutTTY: true,
    stderrTTY: true,
    stdinReadableEnded: false,
    stdinDestroyed: false,
    stdoutDestroyed: false,
    stderrDestroyed: false,
    columns: 100,
    rows: 30,
    mode: "tui",
    hasUI: true,
    hasIdle: true,
    idle: true,
    hasActiveTools: true,
    activeTools: [],
    activeToolsThrows: false,
    hasSettings: true,
    settings: {
      cacheWarming: "off",
      tuiMode: "fullscreen",
      terminal: { hyperlinks: false, showImages: false },
    },
    settingsThrows: false,
    hasSessionId: true,
    sessionId: paths.sessionId,
    sessionIdThrows: false,
    hasSessionDir: true,
    sessionDir,
    sessionDirThrows: false,
    commandCwd: cwd,
  };
  amend(profile, paths);
  await Promise.all([
    writeFile(
      join(sdk, "package.json"),
      JSON.stringify({ name: profile.packageName, version: profile.packageVersion }),
    ),
    writeFile(
      join(root, "wrong-sdk", "package.json"),
      JSON.stringify({ name: "@earendil-works/pi-coding-agent", version: "1.6.1" }),
    ),
  ]);

  stubProperty(process, "platform", profile.platform);
  stubProperty(process, "argv", profile.argv);
  stubProperty(process, "execArgv", profile.execArgv);
  stubProperty(process.stdin, "isTTY", profile.stdinTTY);
  stubProperty(process.stdout, "isTTY", profile.stdoutTTY);
  stubProperty(process.stderr, "isTTY", profile.stderrTTY);
  stubProperty(process.stdin, "readableEnded", profile.stdinReadableEnded);
  stubProperty(process.stdin, "destroyed", profile.stdinDestroyed);
  stubProperty(process.stdout, "destroyed", profile.stdoutDestroyed);
  stubProperty(process.stderr, "destroyed", profile.stderrDestroyed);
  stubProperty(process.stdout, "columns", profile.columns);
  stubProperty(process.stdout, "rows", profile.rows);
  for (const [name, value] of Object.entries(profile.env)) stubEnv(name, value);
  vi.spyOn(process, "cwd").mockReturnValue(cwd);

  const state: RuntimeState = {
    version: profile.version,
    runCalls: [],
    reviewUICalls: 0,
    identityReads: [],
    sourceReads: [],
    notifications: [],
  };
  Reflect.set(globalThis, fixtureKey, state);
  const stateModule = "const state = globalThis[Symbol.for('wash.pi.extension.fixture')];\n";
  await Promise.all([
    writeFile(
      join(root, "host.mjs"),
      `${stateModule}
export const VERSION = state.version;
export const getPackageDir = () => ${JSON.stringify(sdk)};
export const SessionManager = {
  inMemory() { throw new Error("source in-memory sentinel"); },
};
`,
    ),
    writeFile(
      join(root, "command.mjs"),
      `${stateModule}
export async function runPiWash(...args) {
  state.runCalls.push(args);
  return state.runImplementation?.(...args);
}
`,
    ),
    writeFile(
      join(root, "review-ui.mjs"),
      `${stateModule}
export function reviewUI() { state.reviewUICalls++; return {}; }
`,
    ),
  ]);
  const source = await readFile(join(checkout, "packages", "pi", "extension.ts"), "utf8");
  const compiled = transpileModule(source, {
    compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
  }).outputText;
  await writeFile(
    extension,
    compiled
      .replace("@earendil-works/pi-coding-agent", "./host.mjs")
      .replace("./runtime/pi/command.js", "./command.mjs")
      .replace("./review-ui.js", "./review-ui.mjs"),
  );

  const handlers = new Map<string, (event: unknown, ctx: Record<string, unknown>) => unknown>();
  let command: Command | undefined;
  const pi: Record<string, unknown> = {
    on(event: string, handler: (event: unknown, ctx: Record<string, unknown>) => unknown) {
      handlers.set(event, handler);
    },
    registerCommand(name: string, registered: Command) {
      expect(name).toBe("wash");
      command = registered;
    },
  };
  if (profile.hasActiveTools)
    pi.getActiveTools = () => {
      if (profile.activeToolsThrows) throw new Error("active-tools profile sentinel");
      return profile.activeTools;
    };
  if (profile.hasSettings)
    pi.getSettings = () => {
      if (profile.settingsThrows) throw new Error("settings profile sentinel");
      return profile.settings;
    };

  const sessionManager: Record<string, unknown> = {
    getSessionFile() {
      state.sourceReads.push("getSessionFile");
      throw new Error("session file source sentinel");
    },
    getLeafId() {
      state.sourceReads.push("getLeafId");
      throw new Error("leaf source sentinel");
    },
    getBranch() {
      state.sourceReads.push("getBranch");
      throw new Error("branch source sentinel");
    },
  };
  if (profile.hasSessionId)
    sessionManager.getSessionId = () => {
      state.identityReads.push("getSessionId");
      if (profile.sessionIdThrows) throw new Error("session-id profile sentinel");
      return profile.sessionId;
    };
  if (profile.hasSessionDir)
    sessionManager.getSessionDir = () => {
      state.identityReads.push("getSessionDir");
      if (profile.sessionDirThrows) throw new Error("session-dir profile sentinel");
      return profile.sessionDir;
    };

  const ui = {
    notify(text: string, kind: unknown) {
      state.notifications.push({ text, kind });
    },
    custom() {
      state.sourceReads.push("review UI");
      throw new Error("review UI sentinel");
    },
  };
  const ctx: Record<string, unknown> = {
    mode: profile.mode,
    hasUI: profile.hasUI,
    cwd: profile.commandCwd,
    sessionManager,
    ui,
  };
  if (profile.hasIdle) ctx.isIdle = () => profile.idle;

  const imported = (await import(
    `${pathToFileURL(extension).href}?${Date.now()}-${Math.random()}`
  )) as {
    default(api: unknown): void;
  };
  imported.default(pi);
  expect(command).toBeDefined();
  return { command: command!, ctx, handlers, paths, profile, state };
}

async function handoff(
  entries: unknown[],
  draft = "  修正\n\nlast  \n",
  effective?: (messages: PiMessage[]) => PiMessage[],
  columns = 100,
) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "wash-pi-handoff-")));
  roots.push(cwd);
  const file = join(cwd, "session.jsonl");
  const header = { type: "session", id: "session", version: 3, cwd };
  const saved = entries as PiEntry[];
  const branch = (leaf: string | null): PiEntry[] => {
    const entry = saved.find(({ id }) => id === leaf);
    return entry ? [...branch(entry.parentId), entry] : [];
  };
  let leaf = saved.at(-1)!.id;
  const inMemory = (): PiSession => {
    let selected = leaf;
    return {
      ...manager,
      getHeader: () => header,
      getEntries: () => saved,
      getBranch: (id = selected) => branch(id),
      branch: (id) => {
        selected = id;
      },
      buildSessionContext: () => {
        const messages = branch(selected).flatMap(({ message }) => (message ? [message] : []));
        return {
          messages: effective?.(messages) ?? messages,
          thinkingLevel: "off",
          model: "config",
        };
      },
      appendMessage: () => {
        throw new Error("unexpected write");
      },
      createBranchedSession: () => {
        throw new Error("unexpected write");
      },
      buildSessionProjection: () => {
        throw new Error("unexpected projection");
      },
    };
  };
  const manager = {
    getSessionId: () => header.id,
    getSessionDir: () => cwd,
    getSessionFile: () => file,
    getLeafId: () => leaf,
    getBranch: () => branch(leaf),
  };
  const bytes = [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  await writeFile(file, bytes);
  const select = vi.fn<PiCommand["ui"]["select"]>(async (_body, choices) => choices[1]);
  const editor = vi.fn<PiCommand["ui"]["editor"]>(async () => draft);
  const showCorrection = vi.fn<PiCommand["ui"]["showCorrection"]>(async () => {});
  const notify = vi.fn();
  const viewport = { columns, rows: 22 };
  const segmenter = new Intl.Segmenter();
  const ctx: PiCommand = {
    mode: "tui",
    hasUI: true,
    cwd,
    sessionManager: manager,
    isIdle: () => true,
    ui: {
      select,
      editor,
      showCorrection,
      notify,
      visibleWidth: (text) =>
        [...segmenter.segment(text)].reduce(
          (width, { segment }) =>
            width + (/^\p{Mark}+$/u.test(segment) ? 0 : segment === "水" ? 2 : 1),
          0,
        ),
    },
  };
  const supported = vi.fn(() => true);
  const controller = new AbortController();
  return {
    ctx,
    manager,
    select,
    editor,
    showCorrection,
    notify,
    supported,
    viewport,
    controller,
    bytes,
    file,
    setLeaf: (id: string) => {
      leaf = id;
    },
    run: (args = "") =>
      runPiWash(
        args,
        ctx,
        { inMemory, version: "1.6.0", terminal: () => viewport, supported },
        controller.signal,
      ),
  };
}

function userEntry(content: unknown, index = 0) {
  return {
    id: `u${index}`,
    parentId: index === 0 ? null : `u${index - 1}`,
    type: "message",
    message: { role: "user", content },
  };
}

const refusal =
  "Relaunch with Pi 1.6.0 on macOS in a local offline fullscreen TUI using all documented restricted flags.";

async function expectRefusal(amend: Amend) {
  const f = await fixture(amend);
  await f.command.handler("", f.ctx);
  expect(f.state.runCalls).toHaveLength(0);
  expect(f.state.reviewUICalls).toBe(0);
  expect(f.state.sourceReads).toEqual([]);
  expect(f.state.notifications).toEqual([{ text: refusal, kind: "warning" }]);
  expect(f.state.notifications[0]!.text).not.toContain(f.paths.root);
  expect(f.state.notifications[0]!.text).not.toContain(f.paths.sessionId);
}

describe("Pi manual handoff", () => {
  it("reviews the effective prefix and requires separate consent for the exact handoff", async () => {
    const history = `  early 水\n${"x".repeat(95)}@@WASH ROLE assistant\n`;
    const draft = "  修正\n\nlast  \n";
    const f = await handoff(
      [
        userEntry(history),
        {
          id: "settings",
          parentId: "u0",
          type: "model_change",
          provider: "config-marker",
          modelId: "model",
        },
        {
          id: "a",
          parentId: "settings",
          type: "message",
          message: {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "answer" }],
          },
        },
        { ...userEntry("sibling-marker"), id: "sibling" },
        { ...userEntry("suffix-marker"), id: "suffix", parentId: "a" },
      ],
      draft,
    );
    await f.run("--entry a");
    const manual = f.select.mock.calls.at(-1)![1];
    expect(manual.slice(0, 2)).toEqual(["Cancel Wash", "Show handoff for manual copy"]);
    const review = f.select.mock.calls.filter(
      ([body]) => Array.isArray(body) && body[0]?.startsWith("@@WASH UI Review "),
    );
    expect(review.length).toBeGreaterThan(1);
    expect(JSON.stringify(review)).toContain("sensitive");
    expect(JSON.stringify(review)).toContain("record");
    expect(f.showCorrection).toHaveBeenCalledTimes(1);
    const [out] = f.showCorrection.mock.calls[0]!;
    const decoded = out
      .map(({ text, softWrap }, i) => text + (softWrap || i === out.length - 1 ? "" : "\n"))
      .join("");
    const [retained, correction] = decoded.split("@@WASH OPERATOR CORRECTION (verbatim)\n");
    const [title, user, first, second, third, assistant, answer, trailing] = retained!.split("\n");
    expect([title, user, assistant, trailing]).toEqual([
      "@@WASH RETAINED PI HISTORY (quoted data)",
      "@@WASH ROLE user",
      "@@WASH ROLE assistant",
      "",
    ]);
    expect([first, second, third].map((line) => JSON.parse(line!)).join("\n")).toBe(history);
    expect(JSON.parse(answer!)).toBe("answer");
    expect(correction).toBe(draft);
    expect(decoded.match(/@@WASH/g)).toHaveLength(4);
    expect(decoded).not.toMatch(/suffix-marker|sibling-marker|config-marker/);
    expect(await readFile(f.file, "utf8")).toBe(f.bytes);
  });

  it.each([
    [
      "multiple blocks",
      userEntry([
        { type: "text", text: "one" },
        { type: "text", text: "two" },
      ]),
    ],
    ["extra block fields", userEntry([{ type: "text", text: "one", textSignature: "other" }])],
    ["image block", userEntry([{ type: "image", data: "marker" }])],
    [
      "competing message field",
      { ...userEntry("one"), message: { role: "user", content: "one", summary: "hidden-marker" } },
    ],
    ["unsafe terminal text", userEntry("hidden-marker\x1b[2J")],
    ["unsupported entry", { id: "usage", parentId: null, type: "usage" }],
    [
      "malformed settings",
      {
        id: "config",
        parentId: null,
        type: "thinking_level_change",
        thinkingLevel: "off",
        content: "hidden-marker",
      },
    ],
    [
      "compaction",
      { id: "compact", parentId: null, type: "compaction", firstKeptEntryId: "compact" },
    ],
  ])("refuses %s before the editor without echoing text", async (_name, bad) => {
    const f = await handoff([bad, { ...userEntry("ok", 1), parentId: bad.id }]);
    await f.run();
    expect(f.editor).not.toHaveBeenCalled();
    expect(f.showCorrection).not.toHaveBeenCalled();
    expect(JSON.stringify(f.notify.mock.calls)).not.toContain("hidden-marker");
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it("rejects divergent effective text and a native closed tool pair", async () => {
    const divergence = await handoff([userEntry("saved")], "draft", (messages) => [
      { ...messages[0]!, content: "effective" },
    ]);
    await divergence.run();
    const tools = await handoff([
      userEntry("saved"),
      {
        id: "call",
        parentId: "u0",
        type: "message",
        message: {
          role: "assistant",
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "t", name: "tool" }],
        },
      },
      {
        id: "result",
        parentId: "call",
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "t",
          toolName: "tool",
          isError: false,
          content: "output",
        },
      },
    ]);
    await tools.run();
    for (const f of [divergence, tools]) {
      expect(f.editor).not.toHaveBeenCalled();
      expect(f.showCorrection).not.toHaveBeenCalled();
      expect(f.notify).toHaveBeenCalledWith(
        "Wash cannot copy unsupported or divergent retained Pi history.",
        "warning",
      );
    }
  });

  it.each([
    "x@@WASH x",
    "hidden\rtext",
    "hidden\ttext",
    "hidden\uFFFD",
    "hidden\uD800",
    "hidden\u200F",
  ])("refuses invalid draft %# without review or copy", async (draft) => {
    const f = await handoff([userEntry("plain")], draft);
    await f.run();
    expect(f.select).toHaveBeenCalledTimes(2);
    expect(f.notify).toHaveBeenCalledWith(
      "Wash cannot safely display the exact handoff.",
      "warning",
    );
    expect(f.showCorrection).not.toHaveBeenCalled();
  });

  it("refuses a detached zero-width grapheme and preserves joined graphemes across a wrap", async () => {
    const detached = await handoff([userEntry("a\n\u0301 detached")]);
    await detached.run();
    expect(detached.editor).not.toHaveBeenCalled();
    expect(detached.notify).toHaveBeenCalledWith(
      "Wash cannot safely display the exact handoff.",
      "warning",
    );
    const joined = await handoff([userEntry("plain")], "x".repeat(62) + "水e\u0301", undefined, 64);
    await joined.run();
    expect(joined.showCorrection.mock.calls[0]![0].slice(-2)).toMatchObject([
      { text: "x".repeat(62), softWrap: true },
      { text: "水e\u0301", softWrap: false },
    ]);
  });

  it.each([-1, 0, 1])("enforces inclusive combined limits (boundary offset %s)", async (offset) => {
    const overhead = Buffer.byteLength(
      '@@WASH RETAINED PI HISTORY (quoted data)\n@@WASH ROLE user\n""\n@@WASH OPERATOR CORRECTION (verbatim)\n',
    );
    const cases = [
      [Array.from({ length: 64 + offset }, (_, i) => userEntry("text", i)), "draft"],
      [[userEntry("x".repeat(16384 - overhead - 8192 + offset))], "d".repeat(8192)],
      [[userEntry("text")], "水".repeat(2730) + "x".repeat(2 + offset)],
      [[userEntry("text")], "d" + "\n".repeat(119 + offset)],
      [[userEntry("h\n".repeat(220 + offset) + "h")], "d"],
    ] as const;
    for (const [items, draft] of cases) {
      const f = await handoff([...items], draft, undefined, 250);
      await f.run();
      expect(f.showCorrection).toHaveBeenCalledTimes(offset <= 0 ? 1 : 0);
      if (offset > 0)
        expect(f.notify).toHaveBeenCalledWith(
          "Wash handoff exceeds its message, byte or display row limits.",
          "warning",
        );
    }
  });

  it("requires every page anew after editing and re-cutting; cancel never reveals the handoff", async () => {
    const f = await handoff([userEntry("early"), userEntry("more\n".repeat(15), 1)]);
    f.editor.mockResolvedValueOnce("first draft").mockResolvedValueOnce("second draft");
    const action = ["Edit full correction", "Browse cuts again", "Previous cut", "Cancel Wash"];
    f.select.mockImplementation(async (body, choices) => {
      const heading = Array.isArray(body) ? body[0]! : body;
      if (action.length > 2 && heading.startsWith("@@WASH UI Review 2/")) return action.shift();
      if (action[0] === "Previous cut" && choices.includes(action[0])) return action.shift();
      if (action[0] === "Cancel Wash" && choices.includes("Show handoff for manual copy"))
        return action.shift();
      return choices[1];
    });
    await f.run();
    expect(action).toEqual([]);
    expect(f.editor).toHaveBeenCalledTimes(3);
    expect(
      f.select.mock.calls.filter(
        ([body]) => Array.isArray(body) && body[0]?.startsWith("@@WASH UI Review 1/"),
      ),
    ).toHaveLength(3);
    expect(f.showCorrection).not.toHaveBeenCalled();
  });

  it.each([
    "settings",
    "unverifiable profile",
    "manager",
    "busy",
    "viewport",
    "leaf",
    "sibling bytes",
  ])("checks %s again after consent and before copy", async (change) => {
    const f = await handoff([userEntry("sibling-a"), { ...userEntry("active"), id: "active" }]);
    f.select.mockImplementation(async (_body, choices) => {
      if (choices.includes("Show handoff for manual copy")) {
        if (change === "settings") f.supported.mockReturnValue(false);
        if (change === "unverifiable profile")
          f.supported.mockImplementation(() => {
            throw new Error("Wash private");
          });
        if (change === "manager") f.ctx.sessionManager = { ...f.manager };
        if (change === "busy") f.ctx.isIdle = () => false;
        if (change === "viewport") f.viewport.columns--;
        if (change === "leaf") f.setLeaf("u0");
        if (change === "sibling bytes")
          await writeFile(f.file, f.bytes.replace("sibling-a", "sibling-b"));
      }
      return choices[1];
    });
    await f.run();
    expect(f.notify).toHaveBeenCalledWith(
      "Wash review is stale or unverifiable. Run /wash again.",
      "warning",
    );
    expect(f.showCorrection).not.toHaveBeenCalled();
  });

  it("renders captured dialogs locally, bounds editor paste and stops drawing after close or resize", async () => {
    const inserted = vi.fn();
    const forwarded = vi.fn();
    const fx = {
      layoutRows,
      reviewHeight,
      safeReview,
      getSelectListTheme: () => ({}),
      Editor: class {
        text = "";
        setText(text: string) {
          this.text = text;
        }
        getExpandedText() {
          return this.text;
        }
        insertTextAtCursor(text: string) {
          inserted(text);
          this.text += text;
        }
        handleInput(data: string) {
          forwarded(data);
        }
        render() {
          return [this.text];
        }
      },
      visibleWidth: (text: string) => [...text].length,
      matchesKey: (data: string, key: string) => data === key,
      decodeKittyPrintable: () => undefined,
    };
    Reflect.set(globalThis, fixtureKey, fx);
    const source = await readFile("packages/pi/review-ui.ts", "utf8");
    const compiled = transpileModule(source, {
      compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
    }).outputText.replace(
      /^import \{([\s\S]*?)\} from "[^"]+";$/gm,
      'const {$1} = globalThis[Symbol.for("wash.pi.extension.fixture")];',
    );
    const { reviewUI } = (await import(`data:text/javascript,${encodeURIComponent(compiled)}`)) as {
      reviewUI(ui: unknown): PiCommand["ui"];
    };
    const viewport = { columns: 64, rows: 22 };
    const tui = { terminal: { ...viewport }, requestRender: vi.fn() };
    const keys = { matches: (data: string, key: string) => data === key, getKeys: () => [] };
    const notify = vi.fn();
    let component!: {
      render(width: number): string[];
      handleInput(data: string): void;
      capturesViewportInput: boolean;
      dispose(): void;
    };
    const status = vi.fn();
    const ui = reviewUI({
      custom: (factory: (...args: unknown[]) => typeof component, options: unknown) =>
        new Promise((done) => {
          status(options);
          component = factory(tui, { fg: (_color: string, text: string) => text }, keys, done);
        }),
      notify,
    });
    const controller = new AbortController();
    const options = { signal: controller.signal, viewport };
    const select = ui.select(
      ["@@WASH UI Review 1/1", '"quoted-only"'],
      ["Cancel Wash", "Acknowledge this page"],
      options,
    );
    expect(component.capturesViewportInput).toBe(true);
    component.handleInput("tui.select.down"); // not drawn yet
    expect(component.render(64)).toContain("@@WASH UI > Cancel Wash");
    component.handleInput("tui.select.down");
    component.handleInput("tui.select.confirm");
    expect(await select).toBe("Acknowledge this page");
    expect(component.render(64)).toEqual([]);

    const editor = ui.editor("Correction", "d".repeat(8191), options);
    component.render(64);
    component.handleInput("\x1b[200~水\x1b[201~");
    expect(inserted).not.toHaveBeenCalled();
    expect(component.render(64).join("\n")).toContain("oversized input refused");
    component.handleInput("\x1b[27;2;27700~"); // xterm encoded wide input
    expect(forwarded).not.toHaveBeenCalled();
    component.handleInput("ctrl+g");
    component.handleInput("tui.input.copy");
    expect(forwarded).not.toHaveBeenCalled();
    component.handleInput("\x1b[200~x\x1b[201~");
    component.handleInput("tui.input.submit");
    expect(await editor).toBe("d".repeat(8191) + "x");
    expect(inserted).toHaveBeenCalledExactlyOnceWith("x");

    const payload = `${"q".repeat(65)}\n  draft  \n`;
    const copy = ui.showCorrection(layoutRows(payload, 63, fx.visibleWidth), options);
    const rendered = component.render(64);
    expect(rendered).toContain("@@WASH UI Row ends: S L L E");
    expect(rendered.slice(-4)).toEqual(["q".repeat(63), "qq", "  draft  ", ""]);
    expect(rendered.every((row) => fx.visibleWidth(row) <= 64)).toBe(true);
    expect(rendered.join("\n")).not.toContain("\x1b]52");
    tui.terminal.columns--;
    component.handleInput("down");
    expect(component.render(64)).toEqual([]);
    await copy;
    expect(component.render(64)).toEqual([]);
    tui.terminal.columns = 64;
    const removed = ui.showCorrection(layoutRows(payload, 63, fx.visibleWidth), options);
    const unmounted = component;
    unmounted.dispose();
    await removed;
    expect(unmounted.render(64)).toEqual([]);
    expect(status.mock.calls.map(([value]) => value)).toEqual(
      Array(4).fill({ blocked: { kind: "question", message: "Wash review" } }),
    );
  });

  it("dismisses the open copy on a same-length sibling change and clears its polls", async () => {
    const f = await handoff([userEntry("sibling-a"), { ...userEntry("active"), id: "active" }]);
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    f.showCorrection.mockImplementation(async (_rows, { signal, current }) => {
      expect(current?.()).toBe(true);
      const aborted = new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      await writeFile(f.file, f.bytes.replace("sibling-a", "sibling-b"));
      await vi.advanceTimersByTimeAsync(500);
      await aborted;
      expect(current?.()).toBe(false);
    });
    await f.run();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.notify).toHaveBeenCalledWith(
      "Wash review is stale or unverifiable. Run /wash again.",
      "warning",
    );
  });

  it("expires from the pre-open sample despite a pending poll, and ignores late completion", async () => {
    const nativeOpen = vi.mocked(open).getMockImplementation()!;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const f = await handoff([userEntry("prior")]);
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    f.showCorrection.mockImplementation(async (_rows, { signal, current }) => {
      vi.mocked(open)
        .mockClear()
        .mockImplementation(async (...args) => {
          entered();
          await blocked;
          return nativeOpen(...args);
        });
      expect(current?.()).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      await started;
      expect(open).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1499);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect(current?.()).toBe(false);
    });
    await f.run();
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(open).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.notify).toHaveBeenCalledWith(
      "Wash review is stale or unverifiable. Run /wash again.",
      "warning",
    );
  });
});

describe("Pi extension supported preview boundary", () => {
  it("keeps /wash registered and passes only preview inputs for the exact profile", async () => {
    const f = await fixture();
    expect(f.handlers.size).toBe(0);
    expect(f.state.identityReads).toEqual([]);

    await f.command.handler("", f.ctx);

    expect(f.state.runCalls).toHaveLength(1);
    expect(f.state.reviewUICalls).toBe(1);
    expect(f.state.sourceReads).toEqual([]);
    expect(f.state.notifications).toEqual([]);
    expect(f.state.identityReads).toEqual(["getSessionId", "getSessionDir"]);
    const host = f.state.runCalls[0]![2] as Record<string, unknown>;
    expect(Object.keys(host).sort()).toEqual(["inMemory", "supported", "terminal", "version"]);
    expect(host.version).toBe("1.6.0");
  });

  it("supplies a live launch predicate and hides raw native diagnostics", async () => {
    const f = await fixture();
    f.state.runImplementation = async (...args) => {
      const host = args[2] as { supported(): boolean };
      expect(host.supported()).toBe(true);
      f.profile.settings = { ...(f.profile.settings as object), tuiMode: "inline" };
      expect(host.supported()).toBe(false);
      f.profile.settingsThrows = true;
      expect(host.supported()).toBe(false);
      throw new Error("Wash native diagnostic contains private data");
    };
    await f.command.handler("", f.ctx);
    expect(f.state.notifications).toEqual([
      { text: "Wash could not complete this review", kind: "error" },
    ]);
    expect(f.state.sourceReads).toEqual([]);
  });

  it("keeps concurrency and resize interruption command-local", async () => {
    const f = await fixture();
    f.state.runImplementation = async (...args) => {
      const signal = args[3] as AbortSignal;
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };

    const running = f.command.handler("", f.ctx);
    await vi.waitFor(() => expect(f.state.runCalls).toHaveLength(1));
    await f.command.handler("", f.ctx);
    expect(f.state.notifications).toContainEqual({
      text: "Wash is already in progress",
      kind: "warning",
    });

    process.stdout.emit("resize");
    await running;
    expect(f.state.notifications).toContainEqual({
      text: "Wash review interrupted. Run /wash to review again.",
      kind: "warning",
    });

    f.state.runImplementation = undefined;
    await f.command.handler("", f.ctx);
    expect(f.state.runCalls).toHaveLength(2);
  });

  it("contains no supported publication, finalization, or resume seam", async () => {
    const [command, extension] = await Promise.all([
      readFile("src/pi/command.ts", "utf8"),
      readFile("packages/pi/extension.ts", "utf8"),
    ]);
    for (const marker of [
      "node:crypto",
      "NativeAuditPlan",
      "OpenSession",
      "./publish.js",
      "loadPublication",
      "publicationHold",
      "canPublish",
      "Approve exact plan and publish",
      "finishPiWash",
      "Verified clone and audit committed",
      "Resume:",
    ])
      expect(command).not.toContain(marker);
    expect(command).toContain("Show handoff for manual copy");
    for (const marker of [
      "operatorPublicationCleared",
      "armedRevision",
      "disarmed",
      "getAgentDir",
      "snapshotSession",
      "SessionManager.open",
      'pi.on("session_start"',
      'pi.on("agent_start"',
      'pi.on("before_provider_request"',
      'pi.on("session_shutdown"',
    ])
      expect(extension).not.toContain(marker);
  });

  it("re-evaluates the launch immediately before source access", async () => {
    const f = await fixture();
    stubEnv("NODE_OPTIONS", "--import=synthetic.mjs");

    await f.command.handler("", f.ctx);

    expect(f.state.runCalls).toHaveLength(0);
    expect(f.state.identityReads).toEqual([]);
    expect(f.state.sourceReads).toEqual([]);
    expect(f.state.notifications).toEqual([{ text: refusal, kind: "warning" }]);
  });

  it.each([
    ["wrong version", (p: Profile) => (p.version = "1.6.1")],
    ["missing version", (p: Profile) => (p.version = undefined)],
    ["wrong package name", (p: Profile) => (p.packageName = "synthetic-pi")],
    ["wrong package metadata version", (p: Profile) => (p.packageVersion = "1.6.1")],
    ["wrong platform", (p: Profile) => (p.platform = "linux")],
    ["missing platform", (p: Profile) => (p.platform = undefined)],
    ["RPC mode", (p: Profile) => (p.mode = "rpc")],
    ["missing mode", (p: Profile) => (p.mode = undefined)],
    ["missing UI", (p: Profile) => (p.hasUI = undefined)],
    ["false UI", (p: Profile) => (p.hasUI = false)],
    ["busy session", (p: Profile) => (p.idle = false)],
    ["missing idle detector", (p: Profile) => (p.hasIdle = false)],
    ["active tools", (p: Profile) => (p.activeTools = ["read"])],
    ["missing tools", (p: Profile) => (p.hasActiveTools = false)],
    ["undetectable tools", (p: Profile) => (p.activeTools = undefined)],
    ["throwing tools", (p: Profile) => (p.activeToolsThrows = true)],
    ["missing settings", (p: Profile) => (p.hasSettings = false)],
    ["undetectable settings", (p: Profile) => (p.settings = undefined)],
    ["throwing settings", (p: Profile) => (p.settingsThrows = true)],
    [
      "missing cache policy",
      (p: Profile) => Reflect.deleteProperty(p.settings as object, "cacheWarming"),
    ],
    [
      "wrong cache policy",
      (p: Profile) => Reflect.set(p.settings as object, "cacheWarming", "idle"),
    ],
    [
      "missing TUI setting",
      (p: Profile) => Reflect.deleteProperty(p.settings as object, "tuiMode"),
    ],
    ["wrong TUI setting", (p: Profile) => Reflect.set(p.settings as object, "tuiMode", "regular")],
    [
      "missing terminal settings",
      (p: Profile) => Reflect.deleteProperty(p.settings as object, "terminal"),
    ],
    [
      "missing hyperlink setting",
      (p: Profile) =>
        Reflect.deleteProperty(
          Reflect.get(p.settings as object, "terminal") as object,
          "hyperlinks",
        ),
    ],
    [
      "enabled hyperlinks",
      (p: Profile) =>
        Reflect.set(Reflect.get(p.settings as object, "terminal") as object, "hyperlinks", true),
    ],
    [
      "missing image setting",
      (p: Profile) =>
        Reflect.deleteProperty(
          Reflect.get(p.settings as object, "terminal") as object,
          "showImages",
        ),
    ],
    [
      "enabled images",
      (p: Profile) =>
        Reflect.set(Reflect.get(p.settings as object, "terminal") as object, "showImages", true),
    ],
    ["missing terminal columns", (p: Profile) => (p.columns = undefined)],
    ["narrow terminal", (p: Profile) => (p.columns = 63)],
    ["fractional terminal columns", (p: Profile) => (p.columns = 80.5)],
    ["missing terminal rows", (p: Profile) => (p.rows = undefined)],
    ["short terminal", (p: Profile) => (p.rows = 21)],
    ["ended stdin", (p: Profile) => (p.stdinReadableEnded = true)],
    ["destroyed stdin", (p: Profile) => (p.stdinDestroyed = true)],
    ["destroyed stdout", (p: Profile) => (p.stdoutDestroyed = true)],
    ["destroyed stderr", (p: Profile) => (p.stderrDestroyed = true)],
    ["wrong session", (p: Profile) => (p.sessionId = "other-session")],
    ["missing session identity", (p: Profile) => (p.sessionId = undefined)],
    ["missing session getter", (p: Profile) => (p.hasSessionId = false)],
    ["throwing session getter", (p: Profile) => (p.sessionIdThrows = true)],
    ["wrong session directory", (p: Profile, paths: Paths) => (p.sessionDir = paths.cwd)],
    ["missing session directory", (p: Profile) => (p.sessionDir = undefined)],
    ["missing directory getter", (p: Profile) => (p.hasSessionDir = false)],
    ["throwing directory getter", (p: Profile) => (p.sessionDirThrows = true)],
    ["wrong workspace", (p: Profile, paths: Paths) => (p.commandCwd = paths.sessionDir)],
  ] as [string, Amend][])("refuses %s before source access", async (_name, amend) => {
    await expectRefusal(amend);
  });

  it.each([
    ["stdin", (p: Profile) => (p.stdinTTY = false)],
    ["stdout", (p: Profile) => (p.stdoutTTY = false)],
    ["stderr", (p: Profile) => (p.stderrTTY = false)],
    ["undetectable stdin", (p: Profile) => (p.stdinTTY = undefined)],
  ] as [string, Amend][])(
    "refuses non-local %s TTY state before source access",
    async (_name, amend) => {
      await expectRefusal(amend);
    },
  );

  it.each([
    "NODE_OPTIONS",
    "PI_PACKAGE_DIR",
    "PI_CODING_AGENT_SESSION_DIR",
    "PI_TUI_WRITE_LOG",
    "PI_TUI_DEBUG",
    "PI_TUI_DEBUG_REDRAW",
    "SSH_CLIENT",
    "SSH_CONNECTION",
    "SSH_TTY",
    "MOSH_CONNECTION",
  ])("refuses injected %s before source access", async (name) => {
    await expectRefusal((profile) => {
      profile.env[name] = "synthetic-injection";
    });
  });

  it("refuses wrong-version CLI plus PI_PACKAGE_DIR spoof before source access", async () => {
    await expectRefusal((profile, paths) => {
      profile.argv[1] = paths.wrongCli;
      profile.env.PI_PACKAGE_DIR = paths.sdk;
    });
  });

  it("refuses execArgv before source access", async () => {
    await expectRefusal((profile) => {
      profile.execArgv = ["--import=synthetic.mjs"];
    });
  });

  it.each([
    "--no-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-approve",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--offline",
  ])("refuses a launch missing %s before source access", async (flag) => {
    await expectRefusal((profile) => {
      profile.argv = profile.argv.filter((value) => value !== flag);
    });
  });

  it.each([
    ["missing extension", (p: Profile) => p.argv.splice(p.argv.indexOf("-e"), 2)],
    [
      "relative extension",
      (p: Profile) => {
        p.argv[p.argv.indexOf("-e") + 1] = "extension.mjs";
        expect(isAbsolute(p.argv[p.argv.indexOf("-e") + 1]!)).toBe(false);
      },
    ],
    [
      "wrong extension",
      (p: Profile, paths: Paths) => (p.argv[p.argv.indexOf("-e") + 1] = paths.cli),
    ],
    ["missing session flag", (p: Profile) => p.argv.splice(p.argv.indexOf("--session"), 2)],
    [
      "invalid explicit session",
      (p: Profile) => (p.argv[p.argv.indexOf("--session") + 1] = "bad/session"),
    ],
    ["missing session-dir flag", (p: Profile) => p.argv.splice(p.argv.indexOf("--session-dir"), 2)],
    [
      "relative session directory",
      (p: Profile) => (p.argv[p.argv.indexOf("--session-dir") + 1] = "sessions"),
    ],
    [
      "non-normal session directory",
      (p: Profile, paths: Paths) =>
        (p.argv[p.argv.indexOf("--session-dir") + 1] = `${paths.sessionDir}/../sessions`),
    ],
    ["wrong CLI path", (p: Profile, paths: Paths) => (p.argv[1] = paths.extension)],
    [
      "suffix-compatible CLI from another package root",
      (p: Profile, paths: Paths) => (p.argv[1] = paths.fakeCli),
    ],
    ["unknown launch argument", (p: Profile) => p.argv.push("--mode", "tui")],
  ] as [string, Amend][])("refuses %s before source access", async (_name, amend) => {
    await expectRefusal(amend);
  });

  it("sets exact Pi peer metadata", async () => {
    const metadata = JSON.parse(await readFile("packages/pi/package.json", "utf8"));
    expect(metadata.peerDependencies).toEqual({ "@earendil-works/pi-coding-agent": "1.6.0" });
  });
});
