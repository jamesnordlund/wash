import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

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
  return { command: command!, ctx, handlers, paths, state };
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
    expect(Object.keys(host).sort()).toEqual(["inMemory", "terminal", "version"]);
    expect(host.version).toBe("1.6.0");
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
    expect(command).toContain("Show correction for manual copy");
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
