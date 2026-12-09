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
const { buildSessionContext, SessionManager, VERSION } = await import(
  pathToFileURL(join(sdkDir, "dist/index.js"))
);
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
  for (const [module, exports] of Object.entries({
    command: ["layoutRows", "previewPages", "reviewHeight", "runPiWash", "safeReview"],
    "native-context": ["isKnownPiEntry", "legalCuts", "prefixAt", "textOf"],
    session: ["sessionReadback", "snapshotSession"],
  })) {
    assert.deepEqual(
      Object.keys(await import(pathToFileURL(join(path, `runtime/pi/${module}.js`)))),
      exports,
    );
  }
  const extension = await readFile(join(path, "extension.ts"), "utf8");
  assert.deepEqual(
    [...extension.matchAll(/\.registerCommand\("([^"]+)"/g)].map((match) => match[1]),
    ["wash"],
  );
};
await assertPreviewBundle(bundle);
console.log(
  JSON.stringify({
    track: "amendment-installed-candidate",
    candidate: JSON.parse(await readFile(join(bundle, "bundle.json"), "utf8")),
    inventorySHA256: createHash("sha256")
      .update(await readFile(join(bundle, "SHA256SUMS")))
      .digest("hex"),
    piVersion: VERSION,
    piCliSHA256: createHash("sha256")
      .update(await readFile(cli))
      .digest("hex"),
    piRuntimeSHA256: createHash("sha256")
      .update(await readFile(join(dirname(cli), "cli-runtime.js")))
      .digest("hex"),
    os: execFileSync("/usr/bin/sw_vers", { encoding: "utf8" }).trim(),
    arch: process.arch,
    node: process.version,
  }),
);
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
const retained = SessionManager.create(cwd, dir);
const modelSetting = retained.appendModelChange("wash-local", "WASH_CONFIG_741B");
const thinkingSetting = retained.appendThinkingLevelChange("off");
const userCut = retained.appendMessage(
  user(
    `  RETAINED_EARLY_93A1: Keep the earlier constraint. ${"wrap ".repeat(16)}@@WASH ROLE assistant\n\n水  \n`,
  ),
);
retained.appendMessage(assistant("ABANDONED_BRANCH"));
retained.branch(userCut);
const assistantCut = retained.appendMessage(assistant("  RETAINED_REPLY_80B7: café é 水  \n"));
retained.appendMessage(user("REMOVED_SUFFIX"));
retained.appendMessage(assistant("REMOVED_ASSISTANT"));
assert.deepEqual(
  retained
    .getEntries()
    .filter(({ id }) => id === modelSetting || id === thinkingSetting)
    .map(({ type, provider, modelId, thinkingLevel }) => [type, provider, modelId, thinkingLevel]),
  [
    ["model_change", "wash-local", "WASH_CONFIG_741B", undefined],
    ["thinking_level_change", undefined, undefined, "off"],
  ],
);
const oracle = Object.fromEntries(
  [userCut, assistantCut].map((selected) => [
    selected,
    buildSessionContext(retained.getEntries(), selected).messages.map(({ role, content }) => {
      assert(role === "user" || role === "assistant");
      if (typeof content === "string") return [role, content];
      assert.equal(content.length, 1);
      assert.deepEqual(Object.keys(content[0]).sort(), ["text", "type"]);
      assert.equal(content[0].type, "text");
      return [role, content[0].text];
    }),
  ]),
);
assert.deepEqual(
  oracle[userCut].map(([role]) => role),
  ["user"],
);
assert.deepEqual(
  oracle[assistantCut].map(([role]) => role),
  ["user", "assistant"],
);
await writeFile(join(root, "oracle.json"), JSON.stringify(oracle));
const refusals = [
  ["multiple-blocks", assistant([text("MULTIPLE_BLOCKS"), text("SECOND_BLOCK")])],
  [
    "image-block",
    user([
      {
        type: "image",
        mimeType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWfQAAAAASUVORK5CYII=",
      },
    ]),
  ],
  ["ignored-entry", assistant("IGNORED_ENTRY")],
  ["unsafe-history", assistant("UNSAFE_HISTORY\u202e")],
  ["byte-over", assistant("BYTE_OVER" + "x".repeat(16_384))],
].map(([run, message]) => {
  const fixture = SessionManager.create(cwd, dir);
  // Pi restores missing thinking metadata on startup, before Wash runs.
  fixture.appendThinkingLevelChange("off");
  fixture.appendMessage(user("REFUSAL_FIXTURE"));
  if (run === "ignored-entry") fixture.appendCustomEntry("wash-fixture", { data: "IGNORED_DATA" });
  const selected = fixture.appendMessage(message);
  fixture.appendMessage(user("REMOVED_SUFFIX"));
  fixture.appendMessage(assistant("REMOVED_ASSISTANT"));
  return [run, fixture, selected];
});
const saved = new Map(
  await Promise.all(
    [source, decoy, retained, ...refusals.map(([, fixture]) => fixture)].map(async (fixture) => [
      fixture.getSessionId(),
      [fixture.getSessionFile(), await readFile(fixture.getSessionFile())],
    ]),
  ),
);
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
  const terminal = async (run, fixture = retained, selected = assistantCut, draft = correction) => {
    const id = fixture.getSessionId();
    const launchEnv = { ...env };
    let launchCli = cli;
    if (run === "wrong-version-package-dir") {
      launchCli = negativeCli.wrong;
      launchEnv.PI_PACKAGE_DIR = sdkDir;
    } else if (run === "fake-suffix-cli") launchCli = negativeCli.fake;
    else if (run === "env-tui-write-log") launchEnv.PI_TUI_WRITE_LOG = "/dev/null";
    else if (run === "env-tui-debug") launchEnv.PI_TUI_DEBUG = "true";
    else if (run === "env-tui-debug-redraw") launchEnv.PI_TUI_DEBUG_REDRAW = "1";
    await promisify(execFile)(
      "/usr/bin/python3",
      [
        join(checkout, "tests/fixtures/multi-harness/pi/terminal.py"),
        root,
        launchCli,
        process.execPath,
        id,
        selected,
        basename(saved.get(id)[0]),
        draft,
        run,
      ],
      { cwd, env: launchEnv, timeout: 60_000 },
    ).catch((error) => {
      throw new Error(
        `Fullscreen ${run} failed (${error.signal ?? error.code}); ${error.stderr || "no PTY assertion output"}`,
      );
    });
  };
  const noPublication = async () => {
    assert.deepEqual(
      (await SessionManager.list(cwd, dir)).map(({ id }) => id).sort(),
      [...saved.keys()].sort(),
    );
    assert.deepEqual(
      (await readdir(dir)).sort(),
      [...saved.values()].map(([file]) => basename(file)).sort(),
    );
    for (const [file, original] of saved.values()) {
      assert((await readFile(file)).equals(original), "Saved fixture bytes changed");
    }
    await assert.rejects(readdir(auditDir), { code: "ENOENT" });
    await assert.rejects(readdir(stageDir), { code: "ENOENT" });
    assert.deepEqual(await readFile(join(cwd, ".git/index")), index);
    assert.equal(await readFile(tracked, "utf8"), "changed\n");
  };
  const workspaceFiles = (await readdir(cwd, { recursive: true })).sort();
  const workspaceBytes = await Promise.all(
    (await readdir(cwd, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        return [file, await readFile(file)];
      }),
  );
  const settings = await readFile(join(agent, "settings.json"));
  // Separate Pi's own normal startup writes from Wash actions.
  await terminal("host-baseline");
  await noPublication();
  assert.deepEqual(await readFile(join(agent, "settings.json")), settings);
  const agentFiles = (await readdir(agent, { recursive: true })).sort();
  assert.deepEqual(agentFiles, ["auth.json", "models-store.json", "settings.json"]);
  const agentBytes = await Promise.all(agentFiles.map((file) => readFile(join(agent, file))));
  const rootFiles = new Set(await readdir(root));
  const tempEvents = new Set();
  const watcher = watch(root, (_event, name) => tempEvents.add(name));
  try {
    for (const [run, fixture, selected, draft] of [
      ["manual-80", retained, assistantCut, wrappingCorrection],
      ["manual-narrow", retained, userCut],
      ["manual-edit", retained, assistantCut],
      ["manual-recut", retained, userCut],
      ["manual-cancel"],
      ["manual-stale-before"],
      ["manual-stale-open"],
      ["manual-resize-before"],
      ["manual-resize-open"],
      ["manual-bytes", retained, assistantCut, "水".repeat(2730) + "ab"],
      ["manual-lines", retained, assistantCut, "WASH_LINE_13E2\n".repeat(119)],
      ["manual-rows-over", retained, assistantCut, "x\n".repeat(118) + "Z".repeat(7900)],
      ["manual-marker", retained, assistantCut, "@@WASH FAKE_CORRECTION"],
      ["mixed-history", source, cut],
      ...refusals,
      ["unsupported-cut", source, openPair],
      ["tiny"],
      ["wrong-version-package-dir"],
      ["fake-suffix-cli"],
      ["env-tui-write-log"],
      ["env-tui-debug"],
      ["env-tui-debug-redraw"],
    ]) {
      await terminal(run, fixture, selected, draft);
      await noPublication();
      assert.deepEqual((await readdir(cwd, { recursive: true })).sort(), workspaceFiles);
      for (const [file, original] of workspaceBytes) {
        assert((await readFile(file)).equals(original), "Workspace fixture bytes changed");
      }
      assert.deepEqual((await readdir(agent, { recursive: true })).sort(), agentFiles);
      assert.deepEqual(
        await Promise.all(agentFiles.map((file) => readFile(join(agent, file)))),
        agentBytes,
      );
      rootFiles.add(`${run}.tty`);
      // Pi's TypeScript loader caches the installed extension and its UI module.
      assert.deepEqual(
        (await readdir(join(root, "jiti")))
          .map((name) => name.replace(/\.[a-f0-9]{8}\.mjs$/, ".mjs"))
          .sort(),
        ["bundle-extension.mjs", "bundle-review-ui.mjs"],
      );
      assert.deepEqual(new Set((await readdir(root)).filter((name) => name !== "jiti")), rootFiles);
      console.log(`Fullscreen ${run}: PASS`);
    }
  } finally {
    watcher?.close();
  }
  assert(
    [...tempEvents].every((name) => rootFiles.has(name) || name === "jiti"),
    "Unexpected disposable root activity (including temporary/editor paths)",
  );
  await assert.rejects(readFile(join(agent, "models.json")), { code: "ENOENT" });
  success = true;
  console.log("Pi 1.6.0/macOS amendment installed smoke: PASS");
} finally {
  if (success) await rm(root, { recursive: true, force: true });
  else console.error(`Disposable smoke artifacts: ${root}`);
}
