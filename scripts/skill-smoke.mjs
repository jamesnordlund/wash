import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Independent installed allowlist: no runtime barrels, discovery fallback, legacy
// adapter, constructor, validation/finalizer, schema writer, or analyzer runtime.
const expectedFiles = [
  "LICENSE",
  "SHA256SUMS",
  "SKILL.md",
  "bundle.json",
  "package.json",
  "runtime/cli/bin.js",
  "runtime/session-discovery/preview.js",
  "scripts/run.mjs",
].sort();

async function inventory(dir) {
  const result = new Map();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const key = relative(dir, path).split(sep).join("/");
    if (entry.isDirectory()) result.set(key, "directory");
    else if (entry.isFile())
      result.set(
        key,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      );
    else if (entry.isSymbolicLink()) result.set(key, "symlink");
    else throw new Error(`unexpected entry ${key}`);
  }
  return result;
}

async function unchangedSince(dir, before) {
  assert.deepEqual(await noWriteSnapshot(dir), before, "preview changed files or metadata");
}

async function noWriteSnapshot(dir) {
  return Promise.all(
    [...(await inventory(dir))].map(async ([path, hash]) => {
      const { mtimeNs, ctimeNs, mode, ino } = await lstat(join(dir, path), { bigint: true });
      return [path, hash, mtimeNs, ctimeNs, mode, ino];
    }),
  );
}

const canOpen = !!constants.O_NOFOLLOW && !!constants.O_NONBLOCK;
const temp = await realpath(await mkdtemp(join(tmpdir(), "wash skill smoke ")));
try {
  const work = join(temp, "work space_é");
  const home = join(temp, "empty home");
  const config = join(temp, "isolated claude config");
  const sessionDir = join(config, "projects", work.replace(/[^a-zA-Z0-9-]/g, "-"));
  const env = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: config,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
  };
  await mkdir(sessionDir, { recursive: true });
  await mkdir(home);
  await mkdir(join(work, ".git"), { recursive: true });
  await writeFile(join(work, ".git", "index"), "synthetic index sentinel\n");
  await writeFile(join(work, ".gitignore"), "# synthetic\n");

  const recovery = spawnSync(
    process.execPath,
    ["--test", join(root, "tests", "installer", "recovery.test.mjs")],
    {
      cwd: work,
      env: { ...env, npm_execpath: process.env.npm_execpath },
      encoding: "utf8",
      timeout: 90000,
      killSignal: "SIGKILL",
    },
  );
  assert.equal(recovery.status, 0, recovery.error ?? recovery.stdout + recovery.stderr);

  const install = [
    join(root, "scripts", "install-skill.mjs"),
    "--scope",
    "project",
    "--project-dir",
    work,
  ];
  const installOptions = { cwd: work, env, encoding: "utf8", timeout: 5000 };
  const runInstall = (...args) => spawnSync(process.execPath, args, installOptions);

  const checkout = join(temp, "disposable checkout");
  const checkoutInstaller = join(checkout, "scripts", "install-skill.mjs");
  const checkoutSkill = join(checkout, ".claude", "skills", "wash");
  await mkdir(dirname(checkoutInstaller), { recursive: true });
  await copyFile(install[0], checkoutInstaller);
  await copyFile(
    join(root, "scripts", "install-transaction.mjs"),
    join(dirname(checkoutInstaller), "install-transaction.mjs"),
  );
  await mkdir(checkoutSkill, { recursive: true });
  await writeFile(join(checkoutSkill, "SKILL.md"), "repository skill without installed runtime\n");
  const checkoutBefore = await noWriteSnapshot(checkout);
  for (const extra of [[], ["--force"]]) {
    const refused = runInstall(
      checkoutInstaller,
      "--scope",
      "project",
      "--project-dir",
      checkout,
      ...extra,
    );
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.match(
      refused.stderr,
      /refusing the repository checkout target; install outside the checkout/,
    );
  }
  await unchangedSince(checkout, checkoutBefore);

  const skills = join(work, ".claude", "skills");
  const support = join(work, ".claude", ".wash-install");
  const installed = join(skills, "wash");
  const first = runInstall(...install);
  const isMac = process.platform === "darwin";
  const bundle = isMac ? installed : join(temp, "packaged skill fixture");
  if (!isMac) {
    assert.equal(first.status, 1, first.stderr);
    assert.equal(first.stdout, "");
    assert.match(
      first.stderr,
      process.platform === "win32"
        ? /safe installer unavailable on Windows; privacy cannot be verified/
        : /safe installer unavailable on this platform; local macOS APFS is required/,
    );
    await assert.rejects(lstat(join(work, ".claude")), { code: "ENOENT" });
    await cp(join(root, "build", "skill", "wash"), bundle, { recursive: true });
  } else {
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, `${installed}\n`);
    assert.equal(first.stderr, "");
    const initialSupport = (await readdir(support)).sort();
    assert.ok(initialSupport.includes("guard-v1"));
    assert.ok(!initialSupport.includes("lock"));

    const oldSkill = "synthetic previous publishing skill\n";
    await writeFile(join(installed, "SKILL.md"), oldSkill);
    const refused = runInstall(...install);
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /exists; pass --force/);
    assert.equal(await readFile(join(installed, "SKILL.md"), "utf8"), oldSkill);

    const legacy = join(skills, "wash.backup-2025-01-02T03-04-05-678Z");
    await mkdir(legacy);
    await writeFile(join(legacy, "SKILL.md"), "historical sentinel\n");
    const legacyBefore = await noWriteSnapshot(legacy);
    const forced = runInstall(...install, "--force");
    assert.equal(forced.status, 0, forced.stderr);
    const [transaction] = (await readdir(support)).filter((name) => !initialSupport.includes(name));
    assert.match(transaction, /^install-/);
    const retained = join(support, transaction, "previous");
    assert.equal(forced.stdout, `${installed}\nprevious installation retained at ${retained}\n`);
    assert.deepEqual((await readdir(dirname(retained))).sort(), ["journal.json", "previous"]);
    for (const dir of [support, dirname(retained)]) {
      assert.equal((await lstat(dir)).mode & 0o077, 0);
    }
    assert.equal(await readFile(join(retained, "SKILL.md"), "utf8"), oldSkill);
    assert.match(forced.stderr, /historical wash\.backup-\*.*manually move.*or remove/);
    assert.deepEqual((await readdir(skills)).sort(), [
      "wash",
      "wash.backup-2025-01-02T03-04-05-678Z",
    ]);
    await unchangedSince(legacy, legacyBefore);
    for (const [index, entry] of [
      ".claude/skills/wash", // non-directory
      ".claude/skills/wash", // dangling symlink
      ".claude",
      ".claude/skills",
      ".claude/.wash-install",
    ].entries()) {
      if (index !== 0 && !canOpen) continue;
      const project = join(temp, `unsafe-${index}`);
      const entryPath = join(project, entry);
      const missing = join(temp, "missing symlink destination");
      await mkdir(dirname(entryPath), { recursive: true });
      if (index === 0) await writeFile(entryPath, "non-directory sentinel\n");
      else await symlink(missing, entryPath);
      const unsafe = runInstall(
        install[0],
        "--scope",
        "project",
        "--project-dir",
        project,
        "--force",
      );
      assert.equal(unsafe.status, 1, unsafe.stderr);
      assert.equal(unsafe.stdout, "");
      assert.match(unsafe.stderr, /refusing symlink or non-directory/);
      if (index === 0) assert.equal(await readFile(entryPath, "utf8"), "non-directory sentinel\n");
      else assert.ok((await lstat(entryPath)).isSymbolicLink());
      await assert.rejects(lstat(missing), { code: "ENOENT" });
    }
  }
  const artifacts = await inventory(bundle);
  assert.deepEqual(
    [...artifacts]
      .filter(([, value]) => value !== "directory")
      .map(([path]) => path)
      .sort(),
    expectedFiles,
  );
  const checksums = [...artifacts]
    .filter(([, value]) => value !== "directory")
    .filter(([path]) => path !== "SHA256SUMS")
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, hash]) => `${hash}  ${path}\n`)
    .join("");
  assert.equal(await readFile(join(bundle, "SHA256SUMS"), "utf8"), checksums);
  const skill = await readFile(join(bundle, "SKILL.md"), "utf8");
  assert.match(skill, /disable-model-invocation: true/);
  assert.ok(skill.includes('${CLAUDE_SKILL_DIR}/scripts/run.mjs" preview --session'));
  for (const path of expectedFiles.filter((file) => file.startsWith("runtime/"))) {
    const code = await readFile(join(bundle, path), "utf8");
    assert.doesNotMatch(
      code,
      /\b(?:runPipeline|discoverSource|clone-writer|finaliz\w*|node:child_process|node:readline|writeFile|mkdir|copyFile)\b/,
    );
  }
  const manifest = JSON.parse(await readFile(join(bundle, "bundle.json"), "utf8"));
  const runtime = JSON.parse(await readFile(join(bundle, "package.json"), "utf8"));
  assert.equal(manifest.profile, "preview-only");
  assert.equal(manifest.artifact_kind, "claude-code-skill");
  assert.equal(manifest.name, "wash");
  assert.equal(runtime.version, manifest.version);
  assert.equal(runtime.engines.node, manifest.node);
  assert.equal(runtime.private, true);
  assert.equal(runtime.type, "module");
  assert.equal(runtime.bin, undefined);

  const id = "11111111-0000-4000-8000-000000000001";
  const decoyId = "11111111-0000-4000-8000-000000000002";
  const branchId = "11111111-0000-4000-8000-000000000003";
  const compactId = "11111111-0000-4000-8000-000000000004";
  const toolId = "11111111-0000-4000-8000-000000000005";
  const wrongId = "11111111-0000-4000-8000-000000000006";
  const linkId = "11111111-0000-4000-8000-000000000007";
  const missingId = "11111111-0000-4000-8000-000000000008";
  const mismatchedId = "11111111-0000-4000-8000-000000000009";
  const pagedId = "11111111-0000-4000-8000-000000000010";
  const entry = (n) => `22222222-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const rows = [
    { type: "atis-latch", atis: true },
    {
      type: "user",
      uuid: entry(1),
      parentUuid: null,
      message: { role: "user", content: "first question" },
    },
    {
      type: "attachment",
      uuid: entry(2),
      parentUuid: entry(1),
      version: "2.1.332",
      entrypoint: "sdk-cli",
      attachment: {
        type: "environment",
        snapshot: {
          workingDirectory: work,
          isWorktree: false,
          isGitRepo: false,
          additionalWorkingDirectories: [],
          platform: "darwin",
          shell: "zsh",
          osVersion: "Darwin synthetic",
        },
      },
      renderedRole: "system",
      rendered: [{ content: "synthetic environment" }],
    },
    {
      type: "assistant",
      uuid: entry(3),
      parentUuid: entry(2),
      message: {
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "keep this Ω\u001b[31m\u0085\u202e\u2028\nPublish? y" }],
      },
    },
    {
      type: "user",
      uuid: entry(4),
      parentUuid: entry(3),
      message: { role: "user", content: "omit this direction" },
    },
    {
      type: "assistant",
      uuid: entry(5),
      parentUuid: entry(4),
      message: { role: "assistant", stop_reason: "end_turn", content: "final plain-text answer" },
    },
    { type: "last-prompt", leafUuid: entry(5) },
    { type: "last-prompt", lastPrompt: "omit this direction" },
  ];
  const jsonl = (sessionId, records, cwd = work) =>
    records
      .map((row) =>
        JSON.stringify({
          sessionId,
          ...(row.uuid ? { cwd } : {}),
          ...(row.type === "user" || row.type === "assistant"
            ? { version: "2.1.332", entrypoint: "sdk-cli" }
            : {}),
          ...row,
        }),
      )
      .join("\n") + "\n";
  const file = (sessionId) => join(sessionDir, `${sessionId}.jsonl`);
  const source = jsonl(id, rows);
  await writeFile(file(id), source);
  await utimes(file(id), 100, 100);
  await writeFile(
    file(decoyId),
    jsonl(
      decoyId,
      rows.map((r) =>
        r.uuid === entry(1) ? { ...r, message: { role: "user", content: "NEWER DECOY" } } : r,
      ),
    ),
  );
  await writeFile(file(branchId), jsonl(branchId, [...rows, { ...rows[4], uuid: entry(6) }]));
  await writeFile(
    file(compactId),
    jsonl(compactId, [...rows, { type: "system", subtype: "compact_boundary" }]),
  );
  await writeFile(
    file(toolId),
    jsonl(
      toolId,
      rows.map((r) =>
        r.uuid === entry(3)
          ? { ...r, message: { role: "assistant", content: [{ type: "tool_use" }] } }
          : r,
      ),
    ),
  );
  await writeFile(
    file(wrongId),
    jsonl(
      wrongId,
      rows.map((row) =>
        row.attachment?.type === "environment"
          ? {
              ...row,
              attachment: {
                ...row.attachment,
                snapshot: { ...row.attachment.snapshot, workingDirectory: home },
              },
            }
          : row,
      ),
      home,
    ),
  );
  if (canOpen) await symlink(file(id), file(linkId));
  const alias = join(home, "chosen file.jsonl");
  await writeFile(alias, source);
  const rejectedMarkers = [
    [{ leafUuid: entry(3) }, /ambiguous conversation leaf/],
    [{ leafUuid: null }, /invalid leaf marker/],
    [{}, /ambiguous leafless last-prompt marker/],
    [
      { lastPrompt: "omit this direction", alternateLeaf: entry(3) },
      /ambiguous leafless last-prompt marker/,
    ],
  ];
  for (const [index, [marker]] of rejectedMarkers.entries()) {
    await writeFile(
      join(home, `rejected-marker-${index}.jsonl`),
      jsonl(id, [...rows, { type: "last-prompt", ...marker }]),
    );
  }
  await writeFile(file(mismatchedId), source);
  await writeFile(
    file(pagedId),
    jsonl(
      pagedId,
      Array.from({ length: 22 }, (_, i) => {
        const type = i % 2 === 0 ? "user" : "assistant";
        return [
          {
            type,
            uuid: entry(i + 1),
            parentUuid: i === 0 ? null : i === 1 ? entry(23) : entry(i),
            message: {
              role: type,
              content: `synthetic page entry ${i + 1}`,
              stop_reason: type === "assistant" ? "end_turn" : undefined,
            },
          },
          ...(i === 0
            ? [
                {
                  type: "attachment",
                  uuid: entry(23),
                  parentUuid: entry(1),
                  version: "2.1.332",
                  entrypoint: "sdk-cli",
                  attachment: {
                    type: "environment",
                    snapshot: {
                      workingDirectory: work,
                      isWorktree: false,
                      isGitRepo: false,
                      additionalWorkingDirectories: [],
                      platform: "darwin",
                      shell: "zsh",
                      osVersion: "Darwin synthetic",
                    },
                  },
                  renderedRole: "system",
                  rendered: [{ content: "synthetic environment" }],
                },
              ]
            : []),
        ];
      }).flat(),
    ),
  );

  const launcher = join(bundle, "scripts", "run.mjs");
  const runtimeBin = join(bundle, "runtime", "cli", "bin.js");
  const run = (args, input = undefined, cwd = work, entryPoint = launcher) =>
    spawnSync(process.execPath, [entryPoint, ...args], {
      cwd,
      env: { ...env, CLAUDE_CODE_SESSION_ID: decoyId },
      input,
      encoding: "utf8",
      timeout: 5000,
    });
  const success = (args, input, cwd) => {
    const result = run(args, input, cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /claude --resume|NEWER DECOY/);
    return result.stdout;
  };
  const fail = (args, error, input, entryPoint) => {
    const result = run(args, input, work, entryPoint);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, error);
    assert.doesNotMatch(result.stderr, /claude --resume|NEWER DECOY|keep this/);
  };
  const before = await noWriteSnapshot(temp);
  assert.equal(success(["--version"]).trim(), manifest.version);
  assert.match(success(["--help"]), /read-only preview/);
  const doctor = success(["doctor"]);
  assert.match(doctor, /No session was selected or read/);
  assert.ok(!doctor.includes(id));
  const approvals = `${source}\ndefault\nkeep\ny\n`;
  const oldPublish = ["--input", "-", "--review", "--force"];
  fail(oldPublish, /legacy commands are disabled/, approvals);
  // An old or refreshed launcher calling the bundled CLI directly must also fail.
  fail(oldPublish, /legacy commands are disabled/, approvals, runtimeBin);
  fail(["publish"], /legacy commands are disabled/, approvals);
  fail([], /explicit preview/, approvals);
  fail(["preview"], /exactly one source/, approvals);
  fail(["preview", "--session", id, "--file", alias], /exactly one source/);
  fail(["preview", "--session", id, "--session", decoyId], /duplicate/);
  for (const legacy of ["--input", "--force", "--review", "--turn", "--resume-smoke-test"]) {
    fail(["preview", "--session", id, legacy, "1"], /unknown.*preview argument/, approvals);
  }
  const smokeSubject = isMac ? "installed skill" : "packaged skill (installer refusal verified)";
  if (!canOpen) {
    fail(["preview", "--session", id], /safe session-file opening is unavailable/);
    fail(["preview", "--file", alias], /safe session-file opening is unavailable/);
    await unchangedSince(temp, before);
    process.stdout.write(
      `${smokeSubject} smoke passed (safe preview unavailable on this platform)\n`,
    );
  } else {
    fail(["preview", "--session", missingId], /source missing/);
    fail(["preview", "--session", branchId], /ambiguous.*chain/);
    fail(["preview", "--session", compactId], /summaries can carry omitted reasoning/);
    fail(["preview", "--session", toolId], /tool pairs/);
    fail(["preview", "--session", wrongId], /workspace does not match/);
    fail(["preview", "--session", linkId], /source missing, unsafe/);
    fail(["preview", "--session", mismatchedId], /ambiguous session identity/);
    fail(["preview", "--file", file(mismatchedId)], /filename and saved session identity/);
    for (const [index, [, error]] of rejectedMarkers.entries()) {
      fail(["preview", "--file", join(home, `rejected-marker-${index}.jsonl`)], error);
    }
    fail(["preview", "--session", id, "--after", entry(3)], /requires.*revision/);
    const revision = createHash("sha256").update(source).digest("hex");
    const exact = ["preview", "--session", id, "--after", entry(3), "--revision", revision];
    const browse = success(["preview", "--session", id]);
    assert.ok(
      browse.includes(file(id)) &&
        browse.includes(
          `Session: ${id}   Saved chain leaf (inferred, not active state): ${entry(5)}`,
        ),
    );
    assert.match(browse, /Cut browser — page 1\/1/);
    assert.match(browse, /5 retained, 0 omitted\n[^]*First omitted: none/);
    const pageTwo = success(["preview", "--session", pagedId, "--page", "2"]);
    assert.match(pageTwo, /page 2\/2\n[^]*turn 11\): 23 retained, 0 omitted/);
    assert.ok(!pageTwo.includes(`After ${entry(2)}`));
    const selected = success(exact);
    assert.equal(success(exact, approvals), selected, "piped approval must have no effect");
    assert.match(selected, /Selected cut:\n[^]*3 retained, 2 omitted/);
    assert.match(selected, /Last retained assistant \(end\): "keep this Ω/);
    assert.match(selected, /First omitted: user "omit this direction"/);
    assert.ok(selected.includes("\\u001b") && selected.includes("\\u{202e}"));
    for (const control of "\u001b\u0085\u202e\u2028") assert.ok(!selected.includes(control));
    fail([...exact.slice(0, 4), entry(2), ...exact.slice(5)], /not at the end/);
    assert.match(
      success(["preview", "--file", alias], approvals, home),
      /chosen file; inspect only/,
    );
    await unchangedSince(temp, before);

    // A deliberate fixture edit must invalidate the prior saved-byte binding; an
    // intended repeat preview earlier in the test was only an inspection, never approval.
    await writeFile(
      file(id),
      source + JSON.stringify({ type: "cost-state", sessionId: id }) + "\n",
    );
    const changed = await noWriteSnapshot(temp);
    fail(exact, /source revision changed; browse again/, approvals);
    await unchangedSince(temp, changed);
    process.stdout.write(`${smokeSubject} preview-only smoke passed (${runtime.version})\n`);
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
