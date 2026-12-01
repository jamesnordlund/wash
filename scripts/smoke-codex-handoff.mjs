import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "wash-codex-handoff-"));
const [home, codexHome, cwd, marketplace] = ["home", "codex", "workspace", "marketplace"].map(
  (part) => join(root, part),
);
const env = {
  PATH: process.env.PATH,
  HOME: home,
  CODEX_HOME: codexHome,
  WASH_LOOPBACK_KEY: "synthetic",
  DISABLE_TELEMETRY: "1",
  RUST_LOG: "error",
};
const codex = (...args) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      "codex",
      args,
      { cwd, env, timeout: 25_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve({ stdout })),
    );
    child.stdin.end();
  });
const seed =
  "SOURCE_ONLY_MARKER: Keep the original parser and show me a continuation draft only when asked.";
const mention = "$wash-handoff:wash-handoff";
const draft = "Keep the original parser. Verify the blank-input case before changing its behavior.";
const requests = [];
const errors = [];

const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/responses");
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const n = requests.length;
    const text =
      n === 2
        ? "Manual handoff — no clone created.\n\n```text\n" +
          draft +
          "\n```\n\nReview and paste this into a fresh Codex chat yourself."
        : "WASH_FIXTURE_ACK";
    const item = {
      id: `msg_${n}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    const response = {
      id: `resp_${n}`,
      object: "response",
      created_at: 1,
      status: "completed",
      model: "gpt-5.4",
      output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    };
    const events = [
      ["response.created", { response: { ...response, status: "in_progress", output: [] } }],
      [
        "response.output_item.added",
        { output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      ],
      [
        "response.output_text.delta",
        { item_id: item.id, output_index: 0, content_index: 0, delta: text },
      ],
      ["response.output_item.done", { output_index: 0, item }],
      ["response.completed", { response }],
    ];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [type, data] of events)
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    res.end();
  } catch (error) {
    errors.push(error);
    res.writeHead(400).end();
  }
});

async function threadIds() {
  const app = spawn("codex", ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    app.once("spawn", resolve);
    app.once("error", reject);
  });
  const lines = createInterface({ input: app.stdout });
  const send = (message) => app.stdin.write(JSON.stringify(message) + "\n");
  const timer = setTimeout(() => app.kill(), 12_000);
  try {
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "wash-handoff-smoke", version: "0" } },
    });
    for await (const line of lines) {
      const msg = JSON.parse(line);
      assert(!msg.error, JSON.stringify(msg.error));
      if (msg.id === 1) {
        send({ method: "initialized" });
        send({
          id: 2,
          method: "thread/list",
          params: {
            modelProviders: [],
            sourceKinds: ["exec", "cli", "appServer"],
            archived: false,
          },
        });
      } else if (msg.id === 2) {
        assert.equal(msg.result.nextCursor, null);
        return msg.result.data.map(({ id }) => id).sort();
      }
    }
    throw new Error("Codex thread listing did not complete");
  } finally {
    clearTimeout(timer);
    app.stdin.end();
    lines.close();
    app.kill();
  }
}

function events(stdout) {
  const data = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(data.filter(({ type }) => type === "thread.started").length, 1);
  assert.equal(data.filter(({ type }) => type === "turn.completed").length, 1);
  const items = data.filter(({ item }) => item).map(({ item }) => item);
  assert(
    items.every(({ type }) => ["agent_message", "error", "reasoning"].includes(type)),
    JSON.stringify(items),
  );
  return {
    id: data.find(({ type }) => type === "thread.started").thread_id,
    reply: items.find(({ type }) => type === "agent_message")?.text,
  };
}

try {
  await Promise.all([home, codexHome, cwd].map((path) => mkdir(path)));
  await cp(fileURLToPath(new URL("../packages/codex-handoff", import.meta.url)), marketplace, {
    recursive: true,
  });
  await new Promise((resolve, reject) => {
    provider.once("error", reject);
    provider.listen(0, "127.0.0.1", resolve);
  });
  await writeFile(
    join(codexHome, "config.toml"),
    `model = "gpt-5.4"\nmodel_provider = "washloop"\napproval_policy = "never"\nsandbox_mode = "read-only"\nweb_search = "disabled"\ncheck_for_update_on_startup = false\n[model_providers.washloop]\nname = "Wash loopback"\nbase_url = "http://127.0.0.1:${provider.address().port}/v1"\nwire_api = "responses"\nenv_key = "WASH_LOOPBACK_KEY"\n[features]\nremote_plugin = false\nenable_request_compression = false\nshell_tool = false\nshell_snapshot = false\n`,
  );
  const version = (await codex("--version")).stdout.trim();
  assert.equal(version, "codex-cli 0.172.0");
  await codex("plugin", "marketplace", "add", marketplace);
  const installed = JSON.parse(
    (await codex("plugin", "add", "--json", "wash-handoff@wash-local")).stdout,
  );
  assert.equal(installed.pluginId, "wash-handoff@wash-local");

  const source = events((await codex("exec", "--json", "--skip-git-repo-check", seed)).stdout);
  const handoff = events(
    (await codex("exec", "--json", "--skip-git-repo-check", "resume", source.id, mention)).stdout,
  );
  assert.equal(handoff.id, source.id);
  assert.equal(handoff.reply.split("\n")[0], "Manual handoff — no clone created.");
  assert(handoff.reply.includes("Review and paste this into a fresh Codex chat yourself."));
  assert(handoff.reply.includes(`\`\`\`text\n${draft}\n\`\`\``));
  assert.equal(requests.length, 2);
  assert(JSON.stringify(requests[1].input).includes("Draft a corrective user message using only"));
  assert(JSON.stringify(requests[1].input).includes("SOURCE_ONLY_MARKER"));
  assert.deepEqual(await threadIds(), [source.id]);
  assert.equal(requests.length, 2); // Listing/ignoring the handoff causes no model request.
  assert.deepEqual(await readdir(cwd), []);

  // Explicit operator action: paste just the draft into an ordinary new chat.
  const fresh = events((await codex("exec", "--json", "--skip-git-repo-check", draft)).stdout);
  assert.notEqual(fresh.id, source.id);
  const newInput = requests[2].input;
  assert(
    newInput.some(
      ({ role, content }) => role === "user" && content.some(({ text }) => text === draft),
    ),
  );
  assert(!JSON.stringify(newInput).includes("SOURCE_ONLY_MARKER"));
  assert(!JSON.stringify(newInput).includes("Draft a corrective user message using only"));
  assert.deepEqual(await threadIds(), [source.id, fresh.id].sort());
  assert.equal(requests.length, 3);
  assert.deepEqual(await readdir(cwd), []);
  assert.deepEqual(errors, []);
  console.log(
    `Installed ${version} ${mention}: expansion, same-chat draft, no tools, and manual new-chat paste passed (loopback).`,
  );
} finally {
  provider.closeAllConnections();
  provider.close();
  await rm(root, { recursive: true, force: true });
}
