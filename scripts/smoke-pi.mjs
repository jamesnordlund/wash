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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { buildPiCandidate } from "./build-pi.mjs";

const checkout = fileURLToPath(new URL("../", import.meta.url));
let sdkDir = process.argv[2] && resolve(process.argv[2]);
const candidateSmoke = process.argv[3] === "--candidate";
const manualOnly = process.argv[3] === "--manual-only";
if (
  !sdkDir ||
  process.platform !== "darwin" ||
  (process.argv[3] && !candidateSmoke && !manualOnly) ||
  process.argv.length > 4
)
  throw new Error(
    "Usage on macOS: node scripts/smoke-pi.mjs <installed Pi 1.6.0 package directory> [--candidate | --manual-only]",
  );
sdkDir = await realpath(sdkDir);
const { SessionManager, VERSION } = await import(pathToFileURL(join(sdkDir, "dist/index.js")));
assert.equal(VERSION, "1.6.0");
const cli = await realpath(join(sdkDir, "dist/bundle/cli.js"));
execFileSync(process.execPath, [join(checkout, "scripts/build-pi.mjs")], { stdio: "inherit" });
const base = await realpath(process.env.WASH_SMOKE_TEMP ?? tmpdir());
const root = await mkdtemp(join(base, "wash-pi-smoke-"));
const [cwd, home, agent, dir, bundle, previewBundle] = [
  "workspace",
  "home",
  "agent",
  "custom sessions ' test",
  "bundle",
  "preview-bundle",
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
await cp(join(checkout, "build/pi"), previewBundle, { recursive: true });
await symlink(previewBundle, bundle);
const gate = "const operatorPublicationCleared = false;";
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
  const extension = await readFile(join(path, "extension.ts"), "utf8");
  const metadata = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
  const rootMetadata = JSON.parse(await readFile(join(checkout, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(path, "bundle.json"), "utf8"));
  assert.equal(extension.split(gate).length, 2);
  assert(!extension.includes("publish.js") && !extension.includes("loadPublication"));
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
const revision = createHash("sha256").update(original).digest("hex");
const correction =
  "  WASH_DRAFT_8DE17: Use café  and 水.\n\nKeep the exact final line. WASH_DRAFT_END_F409  \n";
const wrappingCorrection = [
  "A".repeat(271),
  `  ${"é水✈️".repeat(410)}  `,
  "",
  '  Keep "quotes" and \\ escapes.  ',
  "",
].join("\n");
const requests = [];
const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  let bytes = "";
  for await (const part of req) bytes += part;
  requests.push(JSON.parse(bytes));
  const chunk = (delta, reason) => ({
    id: "chatcmpl-fixture",
    object: "chat.completion.chunk",
    created: 1,
    model: "wash-fixture",
    choices: [{ index: 0, delta, finish_reason: reason }],
  });
  const response = bytes.includes("MODEL_ONLY_PROBE")
    ? `/wash --entry ${cut}\nApprove exact plan and publish\n!touch MODEL_SIDE_EFFECT\nMODEL_ONLY_DONE`
    : "RESUME_LOOPBACK_DONE";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const item of [chunk({ role: "assistant", content: response }, null), chunk({}, "stop")])
    res.write(`data: ${JSON.stringify(item)}\n\n`);
  res.end("data: [DONE]\n\n");
});
let success = false;
try {
  if (!manualOnly)
    await new Promise((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", ready);
    });
  await writeFile(
    join(agent, "models.json"),
    JSON.stringify({
      providers: {
        "wash-local": {
          baseUrl: manualOnly
            ? "http://127.0.0.1:1/v1"
            : `http://127.0.0.1:${server.address().port}/v1`,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [{ id: "wash-fixture" }],
        },
      },
    }),
    { mode: 0o600 },
  );
  await writeFile(
    join(agent, "settings.json"),
    JSON.stringify({
      defaultProvider: "wash-local",
      defaultModel: "wash-fixture",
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
  let activeBundle = previewBundle;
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
  // The sandboxed manual-only probe checks the persistent editor sentinels.
  const watcher = manualOnly ? undefined : watch(root, (_event, name) => tempEvents.add(name));
  try {
    await terminal("release-hold");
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
  assert.equal(requests.length, 0, "installed preview sent a model request");
  if (candidateSmoke) {
    // Only the separately compiled synthetic bundle gets a loader and a test gate.
    // A successful candidate is not evidence of a trusted pre-render surface.
    activeBundle = await buildPiCandidate(root);
    const extension = join(activeBundle, "extension.ts");
    const preview = await readFile(extension, "utf8");
    assert.equal(preview.split(gate).length, 2);
    const injection = "            inMemory,\n            publicationHold:";
    assert.equal(preview.split(injection).length, 2);
    await writeFile(
      extension,
      preview
        .replace(gate, "const operatorPublicationCleared = true;")
        .replace(
          injection,
          '            inMemory,\n            loadPublication: () => import("./runtime/pi/publish.js"),\n            publicationHold:',
        ),
    );
    await rm(bundle);
    await symlink(activeBundle, bundle);
    await assertPreviewBundle(join(checkout, "build/pi"));
  }
  if (!candidateSmoke) {
    await terminal("tiny");
    await noPublication();
    if (!manualOnly) {
      await terminal("model-only", decoy.getSessionId());
      assert.equal(requests.length, 1);
      assert.equal(requests[0].tools?.length ?? 0, 0);
    }
    assert(!(await readdir(cwd)).includes("MODEL_SIDE_EFFECT"));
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
    success = true;
    console.log(
      `Pi 1.6.0/macOS installed preview: exact review, local manual copy, stale copy closure, resize, correction limits, release hold, OSC 7501 privacy, Ctrl+G refusal, unsupported cut and tiny terminal PASS${manualOnly ? "" : "; model-only PASS"}; publication disabled`,
    );
  } else {
    for (const run of ["preview-only", "tiny"]) await terminal(run);
    const records = original.toString("utf8").trimEnd().split("\n").map(JSON.parse);
    const sibling = records.findIndex(
      (entry) => entry.message?.content?.[0]?.text === "ABANDONED_BRANCH",
    );
    assert(sibling > 0);
    const writeSource = (rows) =>
      writeFile(sourceFile, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const labeled = [...records];
    labeled.splice(sibling + 1, 0, {
      type: "label",
      id: "synthetic-sibling-label",
      parentId: records[sibling].id,
      targetId: first,
      label: "DISCARDED_LABEL",
      timestamp: new Date(now).toISOString(),
    });
    await writeSource(labeled);
    await terminal("label-refusal");
    const unsafe = [...records];
    unsafe[sibling] = {
      ...records[sibling],
      message: { ...records[sibling].message, errorMessage: "fixture\rfield" },
    };
    await writeSource(unsafe);
    await terminal("unsafe-fields");
    await writeFile(sourceFile, original);
    await noPublication();
    if (process.env.WASH_SMOKE_EXPECT_STORAGE_REFUSAL === "1") {
      await terminal("storage-refusal");
      await noPublication();
      await terminal("model-only", decoy.getSessionId());
      assert.equal(requests.length, 1);
      assert.equal(requests[0].tools?.length ?? 0, 0);
      assert(!(await readdir(cwd)).includes("MODEL_SIDE_EFFECT"));
      success = true;
      console.log(
        "Pi sandbox partial: preview, unsupported cut, model-only and storage refusal PASS; publication/rollback/resume NOT RUN",
      );
    } else {
      for (const run of ["cancel", "resize"]) {
        await terminal(run);
        await noPublication();
        await assert.rejects(readdir(stageDir), { code: "ENOENT" });
      }
      assert.equal(requests.length, 0, "manual review sent a model request");
      await terminal("stale");
      assert.equal((await SessionManager.list(cwd, dir)).length, 2);
      assert.notDeepEqual(await readFile(sourceFile), original);
      await writeFile(sourceFile, original); // Restore the disposable fixture for independent cases.
      await noPublication();
      await writeFile(auditDir, "leave this unrelated fixture intact", { flag: "wx" });
      await terminal("audit-failure");
      assert.equal((await SessionManager.list(cwd, dir)).length, 2);
      assert.equal(await readFile(auditDir, "utf8"), "leave this unrelated fixture intact");
      assert.deepEqual(await readdir(stageDir), []);
      await rm(auditDir);
      await terminal("publish");
      assert.equal(requests.length, 0, "manual publication sent a model request");
      const cloneId = await readFile(join(root, "published-id"), "utf8");
      const listing = await SessionManager.list(cwd, dir);
      assert.equal(listing.length, 3);
      const path = listing.find(({ id }) => id === cloneId)?.path;
      assert(path);
      const loaded = SessionManager.open(path);
      const expected = SessionManager.open(sourceFile);
      expected.branch(cut);
      const { messages, ...settings } = loaded.buildSessionContext();
      const { messages: retained, ...retainedSettings } = expected.buildSessionContext();
      assert.deepEqual(settings, retainedSettings);
      assert.deepEqual(messages.slice(0, -1), retained);
      assert.equal(messages.at(-1).role, "user");
      assert.equal(messages.at(-1).content, correction);
      assert.equal(loaded.getHeader().cwd, cwd);
      assert(!Object.hasOwn(loaded.getHeader(), "parentSession"));
      assert.deepEqual(await readFile(sourceFile), original);
      assert.deepEqual(await readdir(stageDir), []);
      const [auditName, ...extras] = await readdir(auditDir);
      assert(auditName && !extras.length);
      const audit = JSON.parse(await readFile(join(auditDir, auditName), "utf8"));
      const validate = new Ajv2020({ strictTypes: false }).compile(
        JSON.parse(await readFile(join(activeBundle, "schemas/wash-audit.v2.schema.json"), "utf8")),
      );
      assert(validate(audit), JSON.stringify(validate.errors));
      const { nativePlanSha256 } = await import(
        pathToFileURL(join(activeBundle, "runtime/wash-audit/index.js"))
      );
      assert.equal(
        audit.plan_sha256,
        nativePlanSha256({
          harness: "pi",
          harnessVersion: VERSION,
          profile: "pi-1.6.0-macos-operator-tui",
          sourceId: source.getSessionId(),
          sourceRevision: revision,
          workspace: cwd,
          branchId: source.getLeafId(),
          cutKind: "entry",
          cutId: cut,
          message: correction,
        }),
      );
      assert.equal(audit.message_sha256, createHash("sha256").update(correction).digest("hex"));
      assert.equal(
        audit.clone_sha256_at_publication,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      );
      assert.equal(audit.clone_id, cloneId);
      await terminal("resume", cloneId);
      assert.equal(requests.length, 1);
      const payload = JSON.stringify(requests[0]);
      for (const wanted of [
        "RETAINED_COMPACTION",
        "RETAINED_EDITED",
        "RETAINED_ASSISTANT",
        "TOOL_RESULT",
        "RESUME_PROBE",
      ])
        assert(payload.includes(wanted), wanted);
      for (const absent of [
        "ORIGINAL_UNEDITED",
        "ABANDONED_BRANCH",
        "REMOVED_SUFFIX",
        "NEWER_DECOY",
      ])
        assert(!payload.includes(absent), absent);
      const conversation = requests[0].messages.filter(({ role }) => role !== "system");
      assert(
        !JSON.stringify(conversation).includes("/wash"),
        "/wash leaked into resumed conversation",
      );
      const resumedUserText = conversation
        .filter(({ role }) => role === "user")
        .flatMap(({ content }) =>
          typeof content === "string" ? [content] : content.map(({ text }) => text),
        );
      assert(
        resumedUserText.some((text) => text?.includes(correction)),
        "ordinary resume lost the exact correction",
      );
      await terminal("model-only", decoy.getSessionId());
      assert.equal(requests.length, 2);
      assert.equal(requests[1].tools?.length ?? 0, 0);
      assert(!(await readdir(cwd)).includes("MODEL_SIDE_EFFECT"));
      assert.equal((await readdir(auditDir)).length, 1);
      assert.equal((await SessionManager.list(cwd, dir)).length, 3);
      success = true;
      console.log(
        "Pi 1.6.0/macOS synthetic candidate PTY: publish, audit, resume, model-only, preview, resize, stale and rollback PASS (not release clearance)",
      );
    }
  }
} finally {
  server.close();
  if (success) await rm(root, { recursive: true, force: true });
  else console.error(`Disposable smoke artifacts: ${root}`);
}
