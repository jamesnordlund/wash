import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const live = process.argv[2] === "--live";
assert.ok(process.argv.length === (live ? 3 : 2), "usage: smoke-claude-preview.mjs [--live]");
const root = fileURLToPath(new URL("../", import.meta.url));
const fixture = join(root, "tests/fixtures/compatibility/claude-code-2.1.332-two-turn-text.jsonl");
const fixtureWorkspace = "/wash-claude-preview-fixture";
const model = "claude-sonnet-4-6";
const questions = ["Wash fixture question one.", "Wash fixture question two."];
const answers = ["Wash fixture answer one.", "Wash fixture answer two."];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const rowsOf = (bytes) => bytes.trimEnd().split("\n").map(JSON.parse);
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const runHost = promisify(execFile);

const sandbox = "/usr/bin/sandbox-exec";
const claudeBin = process.env.CLAUDE_BIN;
if (live) {
  assert.ok(
    claudeBin?.trim(),
    "Set CLAUDE_BIN to the path of your installed Claude binary for --live",
  );
  assert.equal(process.platform, "darwin", "live smoke requires macOS");
  const probe = spawnSync(sandbox, ["-p", "(version 1) (allow default)", "/usr/bin/true"], {
    encoding: "utf8",
  });
  assert.equal(probe.status, 0, `live smoke needs a working sandbox-exec: ${probe.stderr?.trim()}`);
}

async function capture(work, scratch, env, sessionId) {
  const binary = await realpath(claudeBin);
  assert.ok(!binary.startsWith(scratch + "/"), "expected the installed host binary");
  let requests = 0;
  let providerFailure;
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) {
        chunks.push(chunk);
        assert.ok(chunks.length < 2048, "oversized request");
      }
      assert.equal(request.method, "POST");
      assert.equal(new URL(request.url, "http://127.0.0.1").pathname, "/v1/messages");
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(body.model, model);
      assert.equal(body.tools?.length ?? 0, 0);
      assert.ok(requests < questions.length, "unexpected extra provider request");
      const messages = body.messages;
      assert.ok(JSON.stringify(messages.at(-1)).includes(questions[requests]), "unexpected prompt");
      if (requests === 1) {
        assert.ok(
          messages.some(
            (message) =>
              message.role === "assistant" && JSON.stringify(message).includes(answers[0]),
          ),
          "second request did not carry the first answer",
        );
      }
      const usage = { input_tokens: 10, output_tokens: 7 };
      const frames = [
        [
          "message_start",
          {
            message: {
              id: `msg_wash_smoke_${requests + 1}`,
              type: "message",
              role: "assistant",
              model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { ...usage, output_tokens: 0 },
            },
          },
        ],
        ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
        [
          "content_block_delta",
          { index: 0, delta: { type: "text_delta", text: answers[requests] } },
        ],
        ["content_block_stop", { index: 0 }],
        ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage }],
        ["message_stop", {}],
      ];
      requests++;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        frames
          .map(
            ([type, payload]) =>
              `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`,
          )
          .join(""),
      );
    } catch {
      providerFailure ??= new Error("unexpected request from Claude to the synthetic provider");
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        '{"type":"error","error":{"type":"invalid_request_error","message":"unexpected smoke request"}}',
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address();
    const profile = [
      "(version 1)",
      "(allow default)",
      "(deny network*)",
      `(allow network-outbound (remote ip "localhost:${port}"))`,
      '(deny file-read* (subpath "/Users"))',
      `(allow file-read* (literal ${JSON.stringify(binary)}) (subpath ${JSON.stringify(scratch)}))`,
      "(deny file-write*)",
      `(allow file-write* (subpath ${JSON.stringify(scratch)}) (literal "/dev/null"))`,
    ].join("\n");
    const claudeEnv = {
      ...env,
      PATH: "/usr/bin:/bin",
      SHELL: "/bin/zsh",
      TERM: "dumb",
      ANTHROPIC_API_KEY: "wash-disposable-loopback",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
    };
    const options = { cwd: work, env: claudeEnv, encoding: "utf8", timeout: 15000 };
    const version = spawnSync(sandbox, ["-p", profile, binary, "--version"], options);
    assert.equal(version.status, 0, "sandboxed Claude --version failed");
    assert.match(version.stdout, /^2\.1\.332(?:\s|$)/u);
    for (const [index, question] of questions.entries()) {
      const invocation = runHost(
        sandbox,
        [
          "-p",
          profile,
          binary,
          "--print",
          index === 0 ? "--session-id" : "--resume",
          sessionId,
          "--model",
          model,
          "--tools",
          "",
          "--strict-mcp-config",
          "--mcp-config",
          '{"mcpServers":{}}',
          "--setting-sources",
          "",
          "--settings",
          '{"disableAllHooks":true}',
          question,
        ],
        { ...options, killSignal: "SIGKILL", timeout: 60000 },
      );
      invocation.child.stdin.end();
      const { stdout } = await invocation;
      if (providerFailure) throw providerFailure;
      assert.equal(stdout.trim(), answers[index], "Claude returned an unexpected synthetic answer");
      assert.equal(requests, index + 1);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function snapshot(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return Promise.all(
    entries
      .sort((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)))
      .map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        const { mode, ino, mtimeNs, ctimeNs } = await lstat(path, { bigint: true });
        assert.ok(entry.isDirectory() || entry.isFile(), "unexpected scratch artifact");
        return [
          relative(dir, path),
          mode,
          ino,
          mtimeNs,
          ctimeNs,
          entry.isFile() ? sha256(await readFile(path)) : null,
        ];
      }),
  );
}

const scratch = await realpath(await mkdtemp(join(tmpdir(), "wash-claude-preview-")));
try {
  const work = join(scratch, "synthetic work_é");
  const home = join(scratch, "home");
  const config = join(home, ".claude");
  const sessionDir = join(config, "projects", work.replace(/[^a-zA-Z0-9-]/g, "-"));
  const sentinels = join(scratch, "sentinels");
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config, TMPDIR: scratch };
  await mkdir(work);
  await mkdir(home);
  await mkdir(sentinels);
  for (const name of ["git", "claude"]) {
    await writeFile(
      join(sentinels, name),
      '#!/bin/sh\nprintf called > "$TMPDIR/unexpected-child"\nexit 1\n',
      { mode: 0o700 },
    );
  }

  execFileSync(
    process.execPath,
    [join(root, "scripts/install-skill.mjs"), "--scope", "project", "--project-dir", work],
    { cwd: work, env, stdio: "pipe" },
  );
  const installed = join(work, ".claude/skills/wash");
  const launcher = join(installed, "scripts/run.mjs");
  const inventory = (await snapshot(installed)).filter((entry) => entry.at(-1) !== null);
  assert.deepEqual(inventory.map(([path]) => path).sort(), [
    "LICENSE",
    "SHA256SUMS",
    "SKILL.md",
    "bundle.json",
    "package.json",
    "runtime/cli/bin.js",
    "runtime/session-discovery/preview.js",
    "scripts/run.mjs",
  ]);
  assert.equal(
    JSON.parse(await readFile(join(installed, "bundle.json"), "utf8")).profile,
    "preview-only",
  );
  const checksumPath = join(installed, "SHA256SUMS");
  const checksums = new Map(
    (await readFile(checksumPath, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => line.split("  ").reverse()),
  );
  assert.deepEqual(
    checksums,
    new Map(
      inventory
        .filter(([path]) => path !== "SHA256SUMS")
        .map(([path, ...info]) => [path, info.at(-1)]),
    ),
  );

  await mkdir(sessionDir, { recursive: true });
  const decoyId = randomUUID();
  const run = (args, cwd = work) =>
    spawnSync(process.execPath, [launcher, ...args], {
      cwd,
      env: { ...env, PATH: sentinels, CLAUDE_CODE_SESSION_ID: decoyId },
      encoding: "utf8",
      timeout: 5000,
    });
  const success = (args, cwd) => {
    const result = run(args, cwd);
    assert.equal(result.status, 0, "expected preview success");
    assert.ok(result.stderr === "", "preview success emitted stderr");
    assert.ok(
      !/NEWER DECOY|claude --resume|removed synthetic host prompt/.test(result.stdout),
      "unexpected preview output",
    );
    return result.stdout;
  };
  const refusal = (args, error, cwd) => {
    const result = run(args, cwd);
    assert.equal(result.status, 1, `expected refusal: ${error}`);
    assert.ok(result.stdout === "", "refusal emitted stdout");
    assert.ok(/^wash: [^\r\n]{1,160}\n$/.test(result.stderr), "unbounded refusal diagnostic");
    assert.ok(
      !/NEWER DECOY|Wash fixture|PRIVATE_RECORD|claude --resume/.test(result.stderr),
      "refusal disclosed fixture data",
    );
    assert.ok(
      typeof error === "string" ? result.stderr === `wash: ${error}\n` : error.test(result.stderr),
      `expected refusal diagnostic: ${error}`,
    );
  };

  const checked = (flags, path, bytes, expected, cwd) => {
    const rows = rowsOf(bytes);
    const linked = rows.filter((row) => row.uuid);
    const revision = sha256(bytes);
    const browse = success(["preview", ...flags], cwd);
    assert.ok(browse.includes(`Source: ${JSON.stringify(path)}\n`));
    assert.ok(browse.includes(`Session: ${linked[0].sessionId}`));
    assert.ok(
      browse.includes(`Saved chain leaf (inferred, not active state): ${linked.at(-1).uuid}`),
    );
    assert.ok(browse.includes(`Revision (SHA-256 of saved bytes): ${revision}`));
    assert.ok(
      browse.includes(`${rows.length - linked.length} unlinked metadata records not counted`),
    );
    const cuts = linked.filter((row) => row.type === "assistant").map((row) => row.uuid);
    assert.equal(cuts.length, expected.length);
    const listed = browse.match(/^ {2}After .* \(turn \d+\):.*$/gm) ?? [];
    assert.equal(listed.length, expected.length);
    for (const [index, cut] of cuts.entries()) {
      const args = ["preview", ...flags, "--after", cut, "--revision", revision];
      const exact = success(args, cwd);
      const [retained, omitted] = expected[index];
      const count = `After ${cut} (turn ${index + 1}): ${retained} retained, ${omitted} omitted`;
      assert.ok(listed[index] === `  ${count}`, `unexpected listed cut at turn ${index + 1}`);
      assert.ok(exact.includes(count));
      assert.ok(exact.includes(`Retained turn user: ${JSON.stringify(questions[index])}`));
      assert.ok(exact.includes(`Last retained assistant (end): ${JSON.stringify(answers[index])}`));
      assert.ok(
        exact.includes(
          index + 1 >= cuts.length
            ? "First omitted: none"
            : `First omitted: user ${JSON.stringify(questions[index + 1])}`,
        ),
      );
      assert.equal((exact.match(/\(turn \d+\):/g) ?? []).length, 1);
    }
    return revision;
  };

  const captured = await readFile(fixture, "utf8");
  const bytes = captured.replaceAll(fixtureWorkspace, work);
  const rows = rowsOf(bytes);
  const id = rows[0].sessionId;
  const file = join(sessionDir, `${id}.jsonl`);
  const explicit = join(scratch, "chosen file.jsonl");
  const [assistant, promptSnapshot, firstMarker] = rows.slice(13, 16);
  const [lastAssistant, lastMarker, mode] = rows.slice(24, 27);
  assert.equal(assistant.type, "assistant");
  assert.equal(promptSnapshot.attachment.type, "prompt_snapshot");
  assert.equal(promptSnapshot.parentUuid, assistant.uuid);
  assert.equal(firstMarker.leafUuid, promptSnapshot.uuid);
  assert.equal(lastAssistant.type, "assistant");
  assert.equal(lastMarker.leafUuid, lastAssistant.uuid);
  assert.deepEqual(mode, { type: "mode", mode: "normal", sessionId: id });
  const variants = [
    [
      "medium effort",
      jsonl(
        rows.map((row) => {
          if (row.type === "api-request")
            return {
              ...row,
              params: {
                ...row.params,
                output_config: { ...row.params.output_config, effort: "medium" },
              },
            };
          return row.type === "assistant" ? { ...row, effort: "medium" } : row;
        }),
      ),
    ],
    [
      "token limit",
      jsonl(
        rows.map((row) =>
          row.type === "api-request"
            ? { ...row, params: { ...row.params, max_tokens: 16000 } }
            : row,
        ),
      ),
    ],
  ];
  for (const [name, input] of variants) await writeFile(join(scratch, `${name}.jsonl`), input);
  const firstTurn = rows.slice(0, 18);
  const firstTurnFile = join(scratch, "captured first turn.jsonl");
  await writeFile(firstTurnFile, jsonl(firstTurn));
  await writeFile(file, bytes);
  await writeFile(explicit, bytes);
  await utimes(file, 100, 100);
  await writeFile(
    join(sessionDir, `${decoyId}.jsonl`),
    bytes.replaceAll(id, decoyId).replaceAll(questions[0], "NEWER DECOY"),
  );
  const mutate = (index, change) =>
    jsonl(rows.map((row, current) => (current === index ? { ...row, ...change } : row)));
  const requestIndex = rows.findIndex((row) => row.type === "api-request");
  const { params, cacheControl, shapeHash } = rows[requestIndex];
  const [firstSystemCache, secondSystemCache, messageCache] = cacheControl;
  const withMessageCache = (change) => [
    firstSystemCache,
    secondSystemCache,
    { ...messageCache, ...change },
  ];
  const requestCases = [
    ...[
      ["params.thinking", { thinking: { ...params.thinking, budget_tokens: 1024 } }],
      ["params.thinking", { thinking: { ...params.thinking, display: "summarized" } }],
      ["params.thinking", { thinking: [] }],
      [
        "params.output_config",
        { output_config: { ...params.output_config, format: { type: "json_schema" } } },
      ],
      ["params.output_config", { output_config: undefined }],
      ...[3, "PRIVATE_RECORD", undefined].map((effort) => [
        "params.output_config.effort",
        { output_config: { effort } },
      ]),
      ...[{ name: model }, "PRIVATE_RECORD"].map((value) => ["params.model", { model: value }]),
      ...[
        [...params.betas, "PRIVATE_RECORD"],
        [...params.betas.slice(0, -1), { flag: "PRIVATE_RECORD" }],
        [...params.betas.slice(0, -1), "PRIVATE_RECORD"],
        [...params.betas].reverse(),
      ].map((betas) => ["params.betas", { betas }]),
      ...["32000", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map((max_tokens) => [
        "params.max_tokens",
        { max_tokens },
      ]),
      ...[
        { edits: [{ type: "PRIVATE_RECORD", keep: "all" }] },
        { edits: [{ ...params.context_management.edits[0], keep: 0 }] },
        undefined,
      ].map((context_management) => ["params.context_management", { context_management }]),
      ["params fields or shape", { PRIVATE_RECORD: true }],
    ].map(([field, change]) => [field, { params: { ...params, ...change } }]),
    ...[
      { ...cacheControl },
      undefined,
      cacheControl.slice(0, 2),
      [secondSystemCache, firstSystemCache, messageCache],
      withMessageCache({ path: ["tools", 0] }),
      withMessageCache({ path: ["messages", "0", "content", 4] }),
      withMessageCache({ path: ["messages", 0, "content", -1] }),
      withMessageCache({ value: { ...messageCache.value, ttl: "1h" } }),
      withMessageCache({ value: { type: "PRIVATE_RECORD" } }),
      withMessageCache({ scope: "PRIVATE_RECORD" }),
    ].map((cacheControl) => ["API request cacheControl", { cacheControl }]),
    ["API request thread", { thread: { type: "none", id: "PRIVATE_RECORD" } }],
    ["API request echoWireToolInputs", { echoWireToolInputs: true }],
    ["API request keep", { keep: 1 }],
    ["API request fields", { base: shapeHash }],
    ["API request querySource", { querySource: { type: "sdk" } }],
  ];
  const cases = [
    ...[2, 20, 13, 24].flatMap((recordIndex) =>
      ["version", "entrypoint"].flatMap((field) =>
        [
          undefined,
          field === "version" ? "2.1.331" : "cli",
          { value: "PRIVATE_RECORD" },
          field === "version" ? "9.9.9-PRIVATE_RECORD" : "PRIVATE_RECORD",
        ].map((value) => [
          mutate(recordIndex, { [field]: value }),
          new RegExp(`record ${recordIndex + 1}: unsupported Claude Code saved-record profile`),
        ]),
      ),
    ),
    [mutate(3, { attachment: { type: "PRIVATE_RECORD" } }), /unrecognized attachment/],
    [
      jsonl(
        rows
          .filter((_, index) => index !== 3)
          .map((row) =>
            row.parentUuid === rows[3].uuid ? { ...row, parentUuid: rows[3].parentUuid } : row,
          ),
      ),
      /missing or ambiguous linked environment profile/,
    ],
    [
      jsonl(
        rows.flatMap((row, index) => {
          if (index === 3)
            return [
              row,
              {
                ...row,
                uuid: "10000000-0000-4000-8000-000000000104",
                parentUuid: row.uuid,
              },
            ];
          return index === 4
            ? [{ ...row, parentUuid: "10000000-0000-4000-8000-000000000104" }]
            : [row];
        }),
      ),
      /missing or ambiguous linked environment profile/,
    ],
    [mutate(3, { sessionId: decoyId }), /ambiguous session identity/],
    [mutate(3, { cwd: home }), /ambiguous workspace/],
    [mutate(3, { version: "2.1.331" }), /unrecognized attachment/],
    [mutate(3, { entrypoint: "cli" }), /unrecognized attachment/],
    [mutate(3, { parentUuid: assistant.uuid }), /ambiguous.*chain/],
    ...[undefined, { value: "PRIVATE_RECORD" }, "linux-PRIVATE_RECORD"].map((platform) => [
      mutate(3, {
        attachment: {
          ...rows[3].attachment,
          snapshot: { ...rows[3].attachment.snapshot, platform },
        },
      }),
      /unrecognized attachment/,
    ]),
    [
      mutate(3, {
        attachment: {
          ...rows[3].attachment,
          snapshot: {
            ...rows[3].attachment.snapshot,
            workingDirectory: home,
          },
        },
      }),
      /unrecognized attachment/,
    ],
    [mutate(11, { parentUuid: assistant.uuid }), "record 12: unsupported API request blob"],
    [
      mutate(10, { shape: { ...rows[10].shape, tools: [{ name: "PRIVATE_RECORD" }] } }),
      "record 11: unsupported API request shape",
    ],
    [
      mutate(11, {
        message: { role: "user", content: [{ type: "tool_result", content: "PRIVATE_RECORD" }] },
      }),
      "record 12: unsupported API request blob",
    ],
    ...requestCases.map(([field, change]) => [
      mutate(requestIndex, change),
      `record ${requestIndex + 1}: unsupported ${field}`,
    ]),
    ...[3, "PRIVATE_RECORD"].map((effort) => [
      mutate(13, { effort }),
      "record 14: unsupported assistant effort",
    ]),
    [mutate(13, { sessionId: undefined }), "record 14: missing message identity or workspace"],
    [mutate(0, { leafUuid: assistant.uuid }), /unrecognized metadata/],
    [mutate(13, { type: "PRIVATE_RECORD" }), /unknown conversation record/],
    [
      mutate(13, { message: { ...assistant.message, content: [{ type: "tool_use" }] } }),
      /tool pairs/,
    ],
    [mutate(13, { parentUuid: rows[2].uuid }), /ambiguous.*chain/],
    [mutate(13, { cwd: home }), /ambiguous workspace/],
    [
      mutate(14, { attachment: { ...rows[14].attachment, tools: ["PRIVATE_RECORD"] } }),
      /unrecognized attachment/,
    ],
    [mutate(15, { leafUuid: assistant.uuid }), /ambiguous conversation leaf/],
    [mutate(25, { leafUuid: promptSnapshot.uuid }), /ambiguous conversation leaf/],
    [jsonl(rows.filter((row) => row !== lastMarker)), /missing or ambiguous conversation leaf/],
    [
      jsonl(firstTurn.filter((row) => row !== firstMarker)),
      /missing or ambiguous conversation leaf/,
    ],
    [mutate(26, { mode: "PRIVATE_RECORD" }), /unrecognized metadata/],
    [mutate(26, { leafUuid: lastAssistant.uuid }), /unrecognized metadata/],
    [mutate(26, { sessionId: undefined }), /unrecognized metadata/],
    [mutate(26, { sessionId: decoyId }), /ambiguous session identity/],
    [bytes + '{"type":"system","subtype":"compact_boundary"}\n', /compaction/],
    [bytes + "PRIVATE_RECORD\n", /malformed JSONL/],
  ];
  for (const [index, [input]] of cases.entries()) {
    await writeFile(join(scratch, `refusal-${index}.jsonl`), input);
  }

  const before = await snapshot(scratch);
  const expected = [
    [9, 3],
    [12, 0],
  ];
  const revision = checked(["--session", id], file, bytes, expected);
  checked(["--file", explicit], explicit, bytes, expected, home);
  checked(["--file", firstTurnFile], firstTurnFile, jsonl(firstTurn), [[9, 0]]);
  for (const [name, input] of variants) {
    const path = join(scratch, `${name}.jsonl`);
    assert.deepEqual(
      rowsOf(input)
        .filter((row) => row.type === "assistant")
        .map((row) => row.uuid),
      [assistant.uuid, lastAssistant.uuid],
    );
    checked(["--file", path], path, input, expected);
  }
  for (const [index, [, error]] of cases.entries()) {
    refusal(["preview", "--file", join(scratch, `refusal-${index}.jsonl`)], error);
  }
  refusal(["preview", "--session", randomUUID()], /source missing/);
  refusal(["preview", "--session", id], /source missing/, home);
  refusal(
    ["preview", "--session", id, "--after", promptSnapshot.uuid, "--revision", revision],
    /not at the end/,
  );
  refusal(["resume", id], /legacy commands are disabled/);
  assert.deepEqual(await snapshot(scratch), before, "preview changed files or metadata");

  await writeFile(file, bytes.replace(answers[0], "synthetic updated answer"));
  const changed = await snapshot(scratch);
  refusal(
    ["preview", "--session", id, "--after", assistant.uuid, "--revision", revision],
    /source revision changed/,
  );
  assert.deepEqual(await snapshot(scratch), changed, "stale preview changed files or metadata");
  process.stdout.write(
    `Claude 2.1.332 offline fixture: ${variants.length + 3} installed preview checks and ${cases.length + 5} refusals passed\n`,
  );

  if (live) {
    const liveId = randomUUID();
    const liveWork = join(scratch, "host workspace");
    await mkdir(liveWork);
    await capture(liveWork, scratch, env, liveId);
    const liveDir = join(config, "projects", liveWork.replace(/[^a-zA-Z0-9-]/g, "-"));
    const saved = join(liveDir, `${liveId}.jsonl`);
    const savedBytes = await readFile(saved, "utf8");
    const savedRows = rowsOf(savedBytes);
    const linked = savedRows.filter((row) => row.uuid);
    const savedLeaf = linked.at(-1);
    const marker = savedRows.findLast((row) => row.type === "last-prompt" && row.leafUuid);
    assert.equal(marker?.leafUuid, savedLeaf.uuid, "host did not bind the final linked record");
    assert.ok(
      savedLeaf.type === "assistant" ||
        (savedLeaf.attachment?.type === "prompt_snapshot" &&
          linked.at(-2)?.type === "assistant" &&
          savedLeaf.parentUuid === linked.at(-2).uuid),
      "expected a final answer or its linked prompt snapshot",
    );
    assert.ok(linked.some((row) => row.attachment?.type === "environment"));
    const expected = linked.flatMap((row, index) => {
      if (row.type !== "assistant") return [];
      const retained = index + (linked[index + 1]?.attachment?.type === "prompt_snapshot" ? 2 : 1);
      return [[retained, linked.length - retained]];
    });
    assert.equal(expected.length, 2, "expected two completed plain-text turns");
    assert.ok(expected[0][1] > 0);
    assert.equal(expected[1][1], 0);
    await utimes(saved, 100, 100);
    await writeFile(
      join(liveDir, `${decoyId}.jsonl`),
      savedBytes.replaceAll(liveId, decoyId).replaceAll(questions[0], "NEWER DECOY"),
    );
    const liveBefore = await snapshot(scratch);
    checked(["--session", liveId], saved, savedBytes, expected, liveWork);
    checked(["--file", saved], saved, savedBytes, expected, home);
    assert.deepEqual(await snapshot(scratch), liveBefore, "host preview changed files or metadata");
    process.stdout.write(
      "Claude 2.1.332 two-turn host capture passed the installed preview smoke\n",
    );
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
