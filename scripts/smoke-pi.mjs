import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { watch } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const checkout = fileURLToPath(new URL("../", import.meta.url));
let sdkDir = process.argv[2] && resolve(process.argv[2]);
if (!sdkDir || process.platform !== "darwin" || process.argv.length !== 3)
  throw new Error(
    "Usage on macOS: node scripts/smoke-pi.mjs <installed Pi 1.6.0 package directory>",
  );
sdkDir = await realpath(sdkDir);
const { SessionManager, VERSION } = await import(pathToFileURL(join(sdkDir, "dist/index.js")));
assert.equal(VERSION, "1.6.0");
const cli = await realpath(join(sdkDir, "dist/bundle/cli.js"));
execFileSync(process.execPath, [join(checkout, "scripts/build-pi.mjs")], { stdio: "inherit" });
const base = await realpath(process.env.WASH_SMOKE_TEMP ?? tmpdir());
const root = await mkdtemp(join(base, "wash-pi-smoke-"));
const [cwd, home, agent, dir, bundle] = [
  "workspace",
  "home",
  "agent",
  "custom sessions ' test",
  "bundle",
].map((name) => join(root, name));
for (const path of [cwd, home, agent, dir]) await mkdir(path, { mode: 0o700 });
const negativeCli = {
  fake: join(root, "fake-sdk", "dist", "bundle", "cli.js"),
  wrong: join(root, "wrong-version-sdk", "dist", "bundle", "cli.js"),
};
await mkdir(dirname(negativeCli.fake), { recursive: true });
await Promise.all([
  writeFile(join(root, "fake-sdk", "package.json"), JSON.stringify({ type: "module" })),
  writeFile(
    negativeCli.fake,
    `#!/usr/bin/env node\nawait import(${JSON.stringify(
      pathToFileURL(join(sdkDir, "dist", "bundle", "cli-runtime.js")).href,
    )});\n`,
  ),
  cp(sdkDir, join(root, "wrong-version-sdk"), { recursive: true }),
]);
await writeFile(
  join(root, "wrong-version-sdk", "package.json"),
  JSON.stringify({
    ...JSON.parse(await readFile(join(root, "wrong-version-sdk", "package.json"), "utf8")),
    version: "1.6.1",
  }),
);
await symlink(dirname(dirname(sdkDir)), join(root, "wrong-version-sdk", "node_modules"));
await cp(join(checkout, "build/pi"), bundle, { recursive: true });
const assertPreviewBundle = async (path) => {
  const expected = [
    "LICENSE",
    "SHA256SUMS",
    "bundle.json",
    "extension.ts",
    "package.json",
    "review-ui.ts",
    "runtime/pi/command.js",
    "runtime/pi/native-context.js",
    "runtime/pi/session.js",
    "schemas/wash-audit.v2.schema.json",
  ];
  const directories = new Set(
    expected.flatMap((artifact) => {
      const parts = artifact.split("/");
      return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
    }),
  );
  const files = new Map();
  for (const entry of await readdir(path, { recursive: true, withFileTypes: true })) {
    const artifactPath = join(entry.parentPath, entry.name);
    const artifact = relative(path, artifactPath).split(sep).join("/");
    if (entry.isDirectory()) {
      assert(directories.has(artifact), `Unexpected Pi artifact directory ${artifact}`);
      continue;
    }
    assert(entry.isFile(), `Unexpected Pi artifact entry ${artifact}`);
    files.set(
      artifact,
      createHash("sha256")
        .update(await readFile(artifactPath))
        .digest("hex"),
    );
  }
  assert.deepEqual([...files.keys()].sort(), expected);
  const metadata = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
  const rootMetadata = JSON.parse(await readFile(join(checkout, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(path, "bundle.json"), "utf8"));
  assert.doesNotMatch(
    await readFile(join(path, "runtime/pi/command.js"), "utf8"),
    /(?:approv|publicat|publish|finishPiWash|clone|audit|resume)/i,
  );
  assert.equal(metadata.version, rootMetadata.version);
  assert.deepEqual(metadata.peerDependencies, {
    "@earendil-works/pi-coding-agent": "1.6.0",
  });
  assert.deepEqual(manifest, {
    artifact_kind: "pi-extension",
    name: metadata.name,
    version: rootMetadata.version,
    node: rootMetadata.engines.node,
    profile: "pi-1.6.0-macos-operator-tui",
    source_commit: execFileSync("git", ["--no-optional-locks", "rev-parse", "--verify", "HEAD"], {
      cwd: checkout,
      encoding: "utf8",
    }).trim(),
    source_dirty:
      execFileSync(
        "git",
        ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "-z"],
        { cwd: checkout },
      ).length !== 0,
    peer_dependencies: metadata.peerDependencies,
  });
  const checksums = `${expected
    .filter((artifact) => artifact !== "SHA256SUMS")
    .sort()
    .map((artifact) => `${files.get(artifact)}  ${artifact}`)
    .join("\n")}\n`;
  assert.equal(await readFile(join(path, "SHA256SUMS"), "utf8"), checksums);
};
await assertPreviewBundle(bundle);
const gitEnv = {
  PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
  HOME: home,
  TMPDIR: root,
  XDG_CONFIG_HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};
const env = {
  ...gitEnv,
  PI_CODING_AGENT_DIR: agent,
  PI_PROGRAM_STATUS: "1",
  TERM: "xterm-256color",
};
const git = (...args) => execFileSync("/usr/bin/git", args, { cwd, env });
git("init", "-q", "--template=");
const tracked = join(cwd, "tracked");
await writeFile(tracked, "baseline\n");
git("add", "--", "tracked");
await writeFile(tracked, "changed\n");
const index = await readFile(join(cwd, ".git/index"));
// A known dirty fixture must still be reported as unknown by preview.
assert.equal(git("diff", "--name-only").toString().trim(), "tracked");
// A synthetic launch/prompt sentinel, not a real editor. Never copy the draft.
await writeFile(
  join(root, "editor-sentinel.sh"),
  `
: > ../external-editor-launched
if test -f "$1"; then : > ../external-editor-saw-prompt; fi
`,
);
const now = Date.now();
const text = (text) => ({ type: "text", text });
const user = (content) => ({ role: "user", content, timestamp: now });
const assistant = (content, stopReason = "stop") => ({
  role: "assistant",
  content: typeof content === "string" ? [text(content)] : content,
  timestamp: now,
  stopReason,
  provider: "wash-local",
  api: "openai-completions",
  model: "wash-fixture",
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
});
const source = SessionManager.create(cwd, dir);
source.appendModelChange("wash-local", "wash-fixture");
source.appendThinkingLevelChange("off");
const first = source.appendMessage(user("OLDER_ROOT"));
source.appendMessage(assistant("ABANDONED_BRANCH"));
source.branch(first);
const keep = source.appendMessage(user("ORIGINAL_UNEDITED"));
const openPair = source.appendMessage(
  assistant(
    [{ type: "toolCall", id: "call_fixture", name: "read", arguments: { path: "fixture" } }],
    "toolUse",
  ),
);
source.appendMessage({
  role: "toolResult",
  toolCallId: "call_fixture",
  toolName: "read",
  content: [text("TOOL_RESULT")],
  isError: false,
  timestamp: now,
});
source.appendMessage(assistant("RETAINED_ASSISTANT"));
source.appendCompaction("RETAINED_COMPACTION", keep, 100);
const cut = source.appendContextEdit(keep, { content: "RETAINED_EDITED" });
source.appendMessage(user("REMOVED_SUFFIX"));
source.appendMessage(assistant("REMOVED_ASSISTANT"));
const decoy = SessionManager.create(cwd, dir);
decoy.appendMessage(user("NEWER_DECOY"));
decoy.appendMessage(assistant("NEWER_DECOY_ASSISTANT"));
const sourceFile = source.getSessionFile();
const decoyFile = decoy.getSessionFile();
const original = await readFile(sourceFile);
const correction =
  "  WASH_DRAFT_8DE17: Use café  and 水.\n\nKeep the exact final line. WASH_DRAFT_END_F409  \n";
const wrappingCorrection = [
  "A".repeat(271),
  `  ${"é水✈️".repeat(410)}  `,
  "",
  '  Keep "quotes" and \\ escapes.  ',
  "",
].join("\n");
let success = false;
try {
  await writeFile(
    join(agent, "settings.json"),
    JSON.stringify({
      cacheWarming: "off",
      tuiMode: "fullscreen",
      externalEditor: "/bin/sh ../editor-sentinel.sh",
      compaction: { enabled: false },
      terminal: { hyperlinks: false, showImages: false },
    }),
    { mode: 0o600 },
  );
  const auditDir = join(agent, "wash-audits");
  const stageDir = join(agent, "wash-stage");
  const terminal = (run, id = source.getSessionId(), selected = cut, draft = correction) => {
    const launchEnv = { ...env };
    let launchCli = cli;
    if (run === "wrong-version-package-dir") {
      launchCli = negativeCli.wrong;
      launchEnv.PI_PACKAGE_DIR = sdkDir;
    } else if (run === "fake-suffix-cli") launchCli = negativeCli.fake;
    else if (run === "env-tui-write-log") launchEnv.PI_TUI_WRITE_LOG = join(root, "tui-write.log");
    else if (run === "env-tui-debug") launchEnv.PI_TUI_DEBUG = "true";
    else if (run === "env-tui-debug-redraw") launchEnv.PI_TUI_DEBUG_REDRAW = "1";
    return promisify(execFile)(
      "/usr/bin/python3",
      [
        join(checkout, "tests/fixtures/multi-harness/pi/terminal.py"),
        root,
        launchCli,
        process.execPath,
        id,
        selected,
        basename(id === decoy.getSessionId() ? decoyFile : sourceFile),
        draft,
        run,
      ],
      { cwd, env: launchEnv, timeout: 60_000 },
    );
  };
  const noPublication = async () => {
    assert.equal((await SessionManager.list(cwd, dir)).length, 2);
    assert.deepEqual(await readFile(sourceFile), original);
    await assert.rejects(readdir(auditDir), { code: "ENOENT" });
    await assert.rejects(readdir(stageDir), { code: "ENOENT" });
    assert.deepEqual(await readFile(join(cwd, ".git/index")), index);
    assert.equal(await readFile(tracked, "utf8"), "changed\n");
  };
  await noPublication();
  const originalDecoy = await readFile(decoyFile);
  const workspaceFiles = (await readdir(cwd, { recursive: true })).sort();
  const tempEvents = new Set();
  const watcher = watch(root, (_event, name) => tempEvents.add(name));
  try {
    await terminal("preview");
    for (const [run, draft] of [
      ["manual-80", wrappingCorrection],
      ["manual-narrow", correction + "narrowWord"],
      ["manual-stale", correction],
      ["manual-bytes", "水".repeat(2730) + "abc"],
      ["manual-lines", "WASH_LINE_13E2\n".repeat(120)],
      ["manual-resize", wrappingCorrection],
    ]) {
      await terminal(run, source.getSessionId(), cut, draft);
      await noPublication();
      assert.deepEqual(await readFile(decoyFile), originalDecoy);
      assert.deepEqual((await readdir(cwd, { recursive: true })).sort(), workspaceFiles);
    }
  } finally {
    watcher?.close();
  }
  assert(
    ![...tempEvents, ...(await readdir(root))].some((name) =>
      /^(pi-editor-|external-editor-(launched|saw-prompt))/.test(name ?? ""),
    ),
    "Wash triggered the external editor or its temporary prompt path",
  );
  await terminal("unsupported-cut", source.getSessionId(), openPair);
  await noPublication();
  await terminal("tiny");
  await noPublication();
  for (const run of [
    "wrong-version-package-dir",
    "fake-suffix-cli",
    "env-tui-write-log",
    "env-tui-debug",
    "env-tui-debug-redraw",
  ]) {
    await terminal(run);
    await noPublication();
  }
  assert.doesNotMatch(
    await readFile(join(root, "tui-write.log"), "utf8"),
    /Wash legal cut|Wash workspace review|Wash plan/,
  );
  await assert.rejects(readFile(join(agent, "models.json")), { code: "ENOENT" });
  success = true;
  console.log(
    "Pi 1.6.0/macOS installed preview: exact review, user-authored edit, local manual copy, stale copy closure, resize, correction limits, OSC 7501 privacy, Ctrl+G refusal, unsupported cut, pre-source profile refusal, no provider, and no session/audit/clone/correction/workspace writes PASS",
  );
} finally {
  if (success) await rm(root, { recursive: true, force: true });
  else console.error(`Disposable smoke artifacts: ${root}`);
}
