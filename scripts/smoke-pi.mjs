import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (process.argv.length !== 3) {
  throw new Error("Usage: node scripts/smoke-pi.mjs <isolated Pi 1.10.0 package directory>");
}
const root = fileURLToPath(new URL("../", import.meta.url));
const sdk = await realpath(process.argv[2]);
const modules = dirname(dirname(sdk));
const metadata = async (dir) => JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
const pi = join(root, "packages/pi");
const { version, peerDependencies } = await metadata(pi);
assert.equal(version, (await metadata(root)).version);
assert.equal(peerDependencies["@earendil-works/pi-coding-agent"], "1.10.0");
assert.equal(peerDependencies["@earendil-works/pi-tui"], "1.10.0");
for (const [name, pin] of Object.entries(peerDependencies)) {
  const installed = await metadata(join(modules, name));
  assert.equal(installed.name, name);
  assert.equal(installed.version, pin);
}
assert.equal(sdk, await realpath(join(modules, "@earendil-works/pi-coding-agent")));
execFileSync(
  process.execPath,
  [join(root, "node_modules/typescript/bin/tsc"), "-p", pi, "--baseUrl", modules],
  { stdio: "inherit", timeout: 30_000 },
);

// Disposable session files only. No agent, model, credentials, tools or trust flow.
const original = process.cwd();
const temp = await mkdtemp(join(tmpdir(), "wash-pi-"));
try {
  const cwd = join(temp, "workspace");
  const agent = join(temp, "agent");
  const home = join(temp, "home");
  for (const dir of [cwd, agent, home]) await mkdir(dir);
  process.chdir(cwd);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: home,
    TMPDIR: temp,
    PATH: cwd,
    PI_CODING_AGENT_DIR: agent,
    JITI_FS_CACHE: "false",
  });
  const load = (dir) => import(pathToFileURL(join(dir, "dist/index.js")));
  const { VERSION, discoverAndLoadExtensions, SessionManager } = await load(sdk);
  assert.equal(VERSION, "1.10.0");
  const { extensions, errors } = await discoverAndLoadExtensions(
    [join(pi, "extension.ts")],
    cwd,
    agent,
  );
  assert.deepEqual(errors, []);
  assert.equal(extensions.length, 1);
  assert.deepEqual([...extensions[0].commands.keys()], ["wash"]);
  const wash = extensions[0].commands.get("wash");
  assert.equal(typeof wash.handler, "function");
  assert(extensions[0].handlers.has("session_shutdown"));
  assert.equal(extensions[0].tools.size, 0);

  const { fauxAssistantMessage } = await load(join(modules, "@earendil-works/pi-ai"));
  const { getKeybindings } = await load(join(modules, "@earendil-works/pi-tui"));
  const sessions = join(temp, "sessions");
  const source = SessionManager.create(cwd, sessions);
  const user = (content) => ({ role: "user", content, timestamp: Date.now() });
  function turn(label) {
    source.appendMessage(user(`Ask ${label}`));
    return source.appendMessage(fauxAssistantMessage(`Answer ${label}`));
  }
  const a = turn("A");
  turn("sibling");
  source.branch(a);
  turn("B");
  const prefix = source.getBranch();
  turn("C");
  const before = source.getBranch();
  const file = source.getSessionFile();

  // Previous turn, use this cut, paste the correction, fork and send.
  const correction = "  D  \nnext line";
  const down = "\x1b[B";
  const steps = [[down, down], [down], [`\x1b[200~${correction}\x1b[201~`], [down]];
  const tui = { terminal: { columns: 160, rows: 30 }, requestRender() {} };
  const theme = { fg: (_color, text) => text };
  const context = {
    cwd,
    mode: "tui",
    hasUI: true,
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui: {
      notify() {},
      async custom(make) {
        let result;
        const view = make(tui, theme, getKeybindings(), (value) => (result = value));
        for (const key of [...steps.shift(), "\r"]) {
          view.render(tui.terminal.columns);
          view.handleInput(key);
        }
        return result;
      },
    },
  };
  const forks = [];
  await wash.handler("", {
    ...context,
    sessionManager: source,
    async fork(id, { position, withSession }) {
      // Branch a separate manager and record the requested input without running an agent.
      const next = SessionManager.open(file, sessions);
      forks.push({ position, file: next.createBranchedSession(id) });
      await withSession({
        ...context,
        sessionManager: next,
        async sendUserMessage(content) {
          next.appendMessage(user(content));
        },
      });
      return { cancelled: false };
    },
  });
  assert.equal(forks.length, 1, "/wash must request exactly one fork");
  assert.equal(forks[0].position, "at");
  const fork = SessionManager.open(forks[0].file, sessions);
  assert.notEqual(fork.getSessionId(), source.getSessionId());
  const branch = fork.getBranch();
  const sent = branch.pop().message;
  assert.deepEqual(branch, prefix);
  assert.equal(sent.role, "user");
  assert.equal(sent.content, correction);
  assert.deepEqual(SessionManager.open(file, sessions).getBranch(), before);
  console.log("Pi 1.10.0 typechecked and loaded /wash; verified the saved cut and correction.");
} finally {
  process.chdir(original);
  await rm(temp, { recursive: true, force: true });
}
