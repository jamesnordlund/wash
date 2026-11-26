import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import { spawn, spawnSync, execFileSync } from "node:child_process";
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
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const sdkDir = process.argv[2];
if (!sdkDir) throw new Error("Usage: node scripts/smoke-pi.mjs <Pi 1.6.0 SDK package directory>");
const { SessionManager, VERSION } = await import(pathToFileURL(join(sdkDir, "dist/index.js")));
assert.equal(VERSION, "1.6.0");
execFileSync(process.execPath, [join(checkout, "scripts/build-pi.mjs")], { stdio: "inherit" });
const root = await realpath(await mkdtemp(join(tmpdir(), "wash-pi-smoke-")));
const [cwd, home, agent, dir, bundle, bin] = [
  "workspace",
  "home",
  "agent",
  "sessions",
  "bundle",
  "bin",
].map((name) => join(root, name));
for (const path of [cwd, home, agent, dir, bin]) await mkdir(path);
await cp(join(checkout, "build/pi"), bundle, { recursive: true });
for (const name of ["pi", "python3"]) {
  const target = execFileSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim();
  await symlink(target, join(bin, name));
}
await symlink(process.execPath, join(bin, "node"));
const env = {
  PATH: `${bin}:/usr/bin:/bin`,
  HOME: home,
  PI_CODING_AGENT_DIR: agent,
  PI_OFFLINE: "1",
  TERM: "xterm-256color",
};
assert.notEqual(spawnSync("/bin/sh", ["-c", "command -v claude"], { env }).status, 0);
const open = (path, sessionDir) => SessionManager.open(path, sessionDir);
const m = SessionManager.create(cwd, dir);
const time = Date.now();
const text = (text) => ({ type: "text", text });
const user = (content) => ({ role: "user", content, timestamp: time });
const assistant = (blocks, stopReason = "stop") => ({
  role: "assistant",
  content: typeof blocks === "string" ? [text(blocks)] : blocks,
  timestamp: time,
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
m.appendModelChange("wash-local", "wash-fixture");
m.appendThinkingLevelChange("off");
const first = m.appendMessage(user("OLDER_ROOT"));
m.appendMessage(assistant("ABANDONED_BRANCH"));
m.branch(first);
const keep = m.appendMessage(user("ORIGINAL_UNEDITED"));
m.appendMessage(
  assistant(
    [{ type: "toolCall", id: "call_fixture", name: "read", arguments: { path: "fixture" } }],
    "toolUse",
  ),
);
m.appendMessage({
  role: "toolResult",
  toolCallId: "call_fixture",
  toolName: "read",
  content: [text("TOOL_RESULT")],
  isError: false,
  timestamp: time,
});
m.appendMessage(assistant("RETAINED_ASSISTANT"));
m.appendCompaction("RETAINED_COMPACTION", keep, 100);
const cut = m.appendContextEdit(keep, { content: "RETAINED_EDITED" });
const onset = m.getBranch().length;
m.appendMessage(user("REMOVED_SUFFIX"));
m.appendMessage(assistant("REMOVED_ASSISTANT"));
const other = SessionManager.create(cwd, dir);
other.appendMessage(user("NEWER_DECOY"));
const original = await readFile(m.getSessionFile());

const requests = [];
const server = createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    const id = "chatcmpl-fixture";
    const chunk = (delta, reason) => ({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model: "wash-fixture",
      choices: [{ index: 0, delta, finish_reason: reason }],
    });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const data of [
      chunk({ role: "assistant", content: JSON.stringify({ onset }) }, null),
      chunk({}, "stop"),
    ])
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    res.end("data: [DONE]\n\n");
  } catch {
    res.writeHead(400).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let success = false;
try {
  await writeFile(
    join(agent, "models.json"),
    JSON.stringify({
      providers: {
        "wash-local": {
          baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
          api: "openai-completions",
          apiKey: "synthetic-key",
          models: [{ id: "wash-fixture" }],
        },
      },
    }),
  );
  execFileSync("pi", ["install", bundle], { cwd, env, stdio: "inherit" });
  const auditDir = join(agent, "wash-audits");
  const terminal = async (run, id = m.getSessionId()) => {
    await new Promise((resolve, reject) => {
      const child = spawn(
        "python3",
        [join(checkout, "tests/fixtures/multi-harness/pi/terminal.py"), root, id, cut, run],
        { cwd, env, stdio: "inherit" },
      );
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`Pi ${run} terminal check failed`)),
      );
    });
    assert.deepEqual(await readFile(m.getSessionFile()), original);
    assert(!(await readdir(root)).some((name) => name.startsWith(".wash-pi-")));
  };
  await terminal("cancel");
  await assert.rejects(readdir(auditDir), { code: "ENOENT" });
  assert.equal((await SessionManager.list(cwd, dir)).length, 2);
  await writeFile(auditDir, "fixture makes audit destination unavailable", { flag: "wx" });
  await terminal("audit-failure");
  assert.equal((await SessionManager.list(cwd, dir)).length, 2);
  assert.equal(await readFile(auditDir, "utf8"), "fixture makes audit destination unavailable");
  await rm(auditDir);
  await terminal("model");
  const cloneId = await readFile(join(root, "published-id"), "utf8");
  const listing = await SessionManager.list(cwd, dir);
  assert.equal(listing.length, 3);
  const cloneFile = listing.find(({ id }) => id === cloneId)?.path;
  assert(cloneFile);
  const loaded = open(cloneFile);
  const correction = loaded.buildSessionContext().messages.at(-1);
  assert.equal(correction.role, "user");
  assert.equal(typeof correction.content, "string");
  const expectedSource = open(m.getSessionFile());
  expectedSource.branch(cut);
  assert.deepEqual(
    loaded.buildSessionContext().messages.slice(0, -1),
    expectedSource.buildSessionContext().messages,
  );
  const auditFiles = await readdir(auditDir);
  assert.equal(auditFiles.length, 1);
  const audit = JSON.parse(await readFile(join(auditDir, auditFiles[0]), "utf8"));
  const schema = JSON.parse(
    await readFile(join(bundle, "schemas/wash-audit.v1.schema.json"), "utf8"),
  );
  const validate = new Ajv2020({ strictTypes: false }).compile(schema);
  assert(validate(audit), JSON.stringify(validate.errors));
  assert.equal(audit.clone_id, cloneId);
  assert.equal(audit.cut.id, cut);
  assert.equal(audit.source.id, m.getSessionId());
  assert.equal(audit.source.revision, createHash("sha256").update(original).digest("hex"));
  assert.equal(audit.message_sha256, createHash("sha256").update(correction.content).digest("hex"));
  const { approvalSha256 } = await import(
    pathToFileURL(join(bundle, "runtime/wash-audit/index.js"))
  );
  assert.equal(
    audit.approval_sha256,
    approvalSha256({
      harness: "pi",
      cutKind: "entry",
      cutId: cut,
      sourceId: m.getSessionId(),
      sourceRevision: audit.source.revision,
      message: correction.content,
    }),
  );
  await terminal("resume", cloneId);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools?.length ?? 0, 0);
  assert.equal(requests[0].messages.filter(({ role }) => role === "user").length, 1);
  const payload = JSON.stringify(requests[0]);
  assert(payload.includes("RETAINED_EDITED"));
  assert(
    !payload.includes("ABANDONED_BRANCH") &&
      !payload.includes("ORIGINAL_UNEDITED") &&
      !payload.includes("/wash"),
  );

  const { snapshotSession, stageCandidate, verifyCandidate, publishCandidate } = await import(
    pathToFileURL(join(bundle, "runtime/pi/session.js"))
  );
  const { piAnalysisView, prefixAt } = await import(
    pathToFileURL(join(bundle, "runtime/pi/analysis.js"))
  );
  const snapshot = await snapshotSession(m, open, join(agent, "sessions"));
  try {
    const view = piAnalysisView(snapshot);
    const expected = prefixAt(snapshot, view, cut);
    const correction = "Use the retained route.  Keep both spaces.\nVerify the fixture.";
    const candidate = await stageCandidate(snapshot, cut, correction);
    assert(!(await SessionManager.list(cwd, dir)).some(({ id }) => id === candidate.id));
    await assert.rejects(
      verifyCandidate(open, candidate, expected, m.getSessionId(), correction + " "),
      /approved prefix/,
    );
    await assert.rejects(
      verifyCandidate(
        open,
        { ...candidate, id: m.getSessionId() },
        expected,
        m.getSessionId(),
        correction,
      ),
      /approved prefix/,
    );
    const verified = await verifyCandidate(open, candidate, expected, m.getSessionId(), correction);
    const bytes = await readFile(candidate.path, "utf8");
    for (const changed of [
      bytes.replace(
        '"role":"user","content":"Use the retained route',
        '"role":"assistant","content":"Use the retained route',
      ),
      bytes.replace("TOOL_RESULT", "WRONG_PREFIX"),
      bytes + "not a session entry\n",
    ]) {
      assert.notEqual(changed, bytes);
      await writeFile(candidate.path, changed);
      await assert.rejects(
        verifyCandidate(open, candidate, expected, m.getSessionId(), correction),
      );
      await assert.rejects(publishCandidate(verified, dir), /changed after verification/);
    }
    await writeFile(candidate.path, bytes);
    const collision = join(dir, basename(verified.path));
    await writeFile(collision, "owned by another writer", { flag: "wx" });
    await assert.rejects(publishCandidate(verified, dir), { code: "EEXIST" });
    assert.equal(await readFile(collision, "utf8"), "owned by another writer");
    await rm(collision);
  } finally {
    await rm(snapshot.stage, { recursive: true, force: true });
  }

  // Check the complete preview at the built command's UI boundary. The PTY
  // checks real presentation/interaction separately without reconstructing text
  // from cursor movement and wrapped terminal rows.
  const { runPiWash } = await import(pathToFileURL(join(bundle, "runtime/pi/command.js")));
  async function commandReview({ directory, beforeApproval = () => {}, notices = [] }) {
    const pages = [];
    let approved = false;
    await runPiWash(
      `--entry ${cut}`,
      {
        mode: "tui",
        hasUI: true,
        cwd,
        sessionManager: m,
        isIdle: () => true,
        ui: {
          async select(title, choices) {
            assert(!approved);
            if (choices.includes("Keep claim")) return "Keep claim";
            const page = /^Wash plan (\d+)\/(\d+)\n([\s\S]*)$/.exec(title);
            assert(page, title);
            pages.push(page[3]);
            assert.equal(Number(page[1]), pages.length);
            if (choices.includes("Continue preview")) {
              assert(pages.length < Number(page[2]));
              return "Continue preview";
            }
            assert.equal(pages.length, Number(page[2]));
            assert(choices.includes("Approve exact plan and publish"));
            approved = true;
            await beforeApproval();
            return "Approve exact plan and publish";
          },
          async input() {
            assert.fail("unexpected review edit");
          },
          notify(text) {
            notices.push(text);
          },
        },
      },
      {
        open,
        defaultSessions: join(agent, "sessions"),
        audit: { directory, version: VERSION },
        terminal: () => ({ columns: 110, rows: 24 }),
      },
      new AbortController().signal,
    );
    assert(approved);
    const match = /^Source: (.+)\nRevision: (.+)\nLast retained Pi entry: (.+)\n\n([\s\S]+)$/.exec(
      pages.join("\n"),
    );
    assert(match);
    const [, sourceId, sourceRevision, cutId, message] = match;
    return { sourceId, sourceRevision, cutId, message };
  }

  const commandAudits = join(agent, "command-audits");
  const approvedPlan = await commandReview({ directory: commandAudits });
  const commandAuditFiles = await readdir(commandAudits);
  assert.equal(commandAuditFiles.length, 1);
  const commandAudit = JSON.parse(
    await readFile(join(commandAudits, commandAuditFiles[0]), "utf8"),
  );
  assert(validate(commandAudit), JSON.stringify(validate.errors));
  const commandListing = await SessionManager.list(cwd, dir);
  assert.equal(commandListing.length, 4);
  const commandClone = commandListing.find(({ id }) => id === commandAudit.clone_id);
  assert(commandClone && commandClone.id !== cloneId && commandClone.id !== m.getSessionId());
  const loadedCorrection = open(commandClone.path).buildSessionContext().messages.at(-1);
  assert.equal(loadedCorrection.role, "user");
  assert.equal(loadedCorrection.content, approvedPlan.message);
  assert.equal(approvedPlan.sourceId, m.getSessionId());
  assert.equal(approvedPlan.sourceRevision, createHash("sha256").update(original).digest("hex"));
  assert.equal(approvedPlan.cutId, cut);
  assert.equal(
    commandAudit.approval_sha256,
    approvalSha256({
      ...approvedPlan,
      harness: "pi",
      cutKind: "entry",
    }),
  );
  assert.deepEqual(await readFile(m.getSessionFile()), original);

  const staleAudits = join(agent, "stale-audits");
  const notices = [];
  let externallyAppended;
  await assert.rejects(
    commandReview({
      directory: staleAudits,
      notices,
      async beforeApproval() {
        assert.deepEqual(await readFile(m.getSessionFile()), original);
        m.appendMessage(user("LATE_FIXTURE_APPEND"));
        externallyAppended = await readFile(m.getSessionFile());
      },
    }),
    /source changed/,
  );
  assert(externallyAppended && !externallyAppended.equals(original));
  assert.deepEqual(await readFile(m.getSessionFile()), externallyAppended);
  assert.deepEqual(
    (await SessionManager.list(cwd, dir)).map(({ id }) => id).sort(),
    commandListing.map(({ id }) => id).sort(),
  );
  await assert.rejects(readdir(staleAudits), { code: "ENOENT" });
  assert(!notices.some((text) => /Resume:|Verified clone/.test(text)));
  assert(!(await readdir(root)).some((name) => name.startsWith(".wash-pi-")));

  const extensionUrl = pathToFileURL(join(bundle, "extension.ts")).href;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL !== extensionUrl || specifier !== "@earendil-works/pi-coding-agent")
        return nextResolve(specifier, context);
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(`
          export const VERSION = "9.9.9";
          export const getAgentDir = () => { throw Error("unexpected staging"); };
          export const SessionManager = { open() { throw Error("unexpected loader"); } };
        `)}`,
      };
    },
  });
  let registerExtension;
  try {
    ({ default: registerExtension } = await import(extensionUrl));
  } finally {
    hook.deregister();
  }
  let handler;
  registerExtension({
    on() {},
    registerCommand(name, command) {
      assert.equal(name, "wash");
      handler = command.handler;
    },
  });
  assert(handler);
  const versionNotices = [];
  await handler(
    "",
    new Proxy(
      { ui: { notify: (...args) => versionNotices.push(args) } },
      {
        get(target, key) {
          assert.equal(key, "ui", "unsupported host must not enter the Wash lifecycle");
          return target.ui;
        },
      },
    ),
  );
  assert.deepEqual(versionNotices, [["Wash requires Pi 1.6.0", "warning"]]);
  success = true;
  console.log("Pi installed lifecycle, loopback analyzer, rollback and resume: PASS");
  console.log("Pi built command exact preview/audit and stale approval refusal: PASS");
  console.log("Pi built extension unsupported version refusal (simulated host SDK): PASS");
} finally {
  server.close();
  if (success) await rm(root, { recursive: true, force: true });
  else console.error(`Disposable smoke artifacts: ${root}`);
}
