import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const scripts = fileURLToPath(new URL("../../scripts/", import.meta.url));
const packageFile = fileURLToPath(new URL("../../package.json", import.meta.url));
const guarded = process.platform === "darwin";
const onDarwin = { skip: guarded ? false : "recovery requires the proven macOS APFS guard" };
const preview = {
  LICENSE: "synthetic license\n",
  "SKILL.md": "synthetic preview skill\n",
  "bundle.json": JSON.stringify({
    name: "wash",
    artifact_kind: "claude-code-skill",
    profile: "preview-only",
  }),
  "package.json": '{"type":"module"}\n',
  "runtime/cli/bin.js": "",
  "runtime/session-discovery/preview.js": "",
  "scripts/run.mjs": 'process.stdout.write("synthetic preview launched\\n");\n',
};
const legacy = "synthetic legacy publishing skill\n";
const checksum = (content) => createHash("sha256").update(content).digest("hex");
const preload = (code) => `data:text/javascript,${encodeURIComponent(code)}`;

async function fixture(t, parent = tmpdir()) {
  const dir = await realpath(await mkdtemp(join(parent, "wash-installer-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, "scripts", "install-skill.mjs");
  const source = join(dir, "build", "skill", "wash");
  const work = join(dir, "project");
  const home = join(dir, "home");
  const skills = join(work, ".claude", "skills");
  const active = join(skills, "wash");
  const support = join(work, ".claude", ".wash-install");
  const guard = join(support, "guard-v1");
  const lock = join(support, "lock");
  const pending = join(support, "pending-v1");
  const staged = join(pending, "staged");
  const journal = join(pending, "journal.json");
  const previous = join(pending, "previous");
  await mkdir(dirname(bin));
  await mkdir(work);
  await mkdir(home);
  for (const name of ["install-skill.mjs", "install-transaction.mjs"]) {
    await copyFile(join(scripts, name), join(dirname(bin), name));
  }
  for (const [path, contents] of Object.entries(preview)) {
    const file = join(source, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
  const sums = Object.keys(preview)
    .sort()
    .map((path) => `${checksum(preview[path])}  ${path}\n`)
    .join("");
  await writeFile(join(source, "SHA256SUMS"), sums);
  const env = { HOME: home, USERPROFILE: home, TMPDIR: dir, TMP: dir, TEMP: dir };
  const args = ({
    recover = false,
    force = false,
    inject,
    scope = "project",
    project = work,
  } = {}) => [
    ...(inject ? ["--import", inject] : []),
    bin,
    ...(recover ? ["recover"] : []),
    "--scope",
    scope,
    ...(scope === "project" ? ["--project-dir", project] : []),
    ...(force ? ["--force"] : []),
  ];
  const options = { env, cwd: work, encoding: "utf8" };
  const run = (config) => spawnSync(process.execPath, args(config), { ...options, timeout: 5000 });
  async function seedLegacy() {
    await mkdir(active, { recursive: true });
    await writeFile(join(active, "SKILL.md"), legacy);
  }
  async function assertPreview() {
    for (const [path, contents] of Object.entries(preview)) {
      assert.equal(await readFile(join(active, path), "utf8"), contents);
    }
    assert.equal(await readFile(join(active, "SHA256SUMS"), "utf8"), sums);
    assert.deepEqual(await readdir(skills), ["wash"]);
    const launched = spawnSync(process.execPath, [join(active, "scripts", "run.mjs")], options);
    assert.equal(launched.status, 0, launched.stderr);
    assert.equal(launched.stdout, "synthetic preview launched\n");
  }
  return {
    bin,
    dir,
    source,
    work,
    home,
    skills,
    active,
    support,
    guard,
    lock,
    pending,
    staged,
    journal,
    previous,
    env,
    args,
    run,
    seedLegacy,
    assertPreview,
  };
}

function intercept(action) {
  return preload(`
    import cp from "node:child_process";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const spawnSync = cp.spawnSync;
    cp.spawnSync = (command, args, options) => {
      const [operation, from, to] = args.slice(4);
      ${action}
      return spawnSync(command, args, options);
    };
    syncBuiltinESMExports();
  `);
}

async function stopAt(t, f, boundary, recover = false) {
  const ready = join(f.dir, `paused-${boundary}-${recover}`);
  const condition =
    boundary === "before-move"
      ? `from === ${JSON.stringify(f.active)}`
      : boundary === "after-move"
        ? `to === ${JSON.stringify(f.previous)}`
        : boundary === "after-bookkeeping"
          ? `from === ${JSON.stringify(f.pending)}`
          : `to === ${JSON.stringify(f.active)}`;
  const pause = `
    fs.writeFileSync(${JSON.stringify(ready)}, "ready");
    process.kill(process.pid, "SIGSTOP");
  `;
  const inject =
    boundary === "during-staging"
      ? preload(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const cp = fs.promises.cp;
    fs.promises.cp = async (from, to, options) => {
      process.umask(0o000);
      fs.mkdirSync(to);
      fs.writeFileSync(to + "/SKILL.md", "partial preview");
      ${pause}
      return cp(from, to, options);
    };
    syncBuiltinESMExports();
  `)
      : intercept(`
    if (operation === "move" && (${condition})) {
      const result = ${boundary === "before-move" ? "null" : "spawnSync(command, args, options)"};
      if (result && result.status !== 0) return result;
      ${pause}
      return result ?? spawnSync(command, args, options);
    }
  `);
  const child = spawn(process.execPath, f.args({ force: !recover, recover, inject }), {
    cwd: f.work,
    env: f.env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (status, signal) => resolve({ status, signal }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  });
  for (let attempt = 0; attempt < 200; attempt++) {
    const paused = await lstat(ready).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (paused)
      return async () => {
        assert.ok(child.kill("SIGKILL"));
        assert.deepEqual(await exited, { status: null, signal: "SIGKILL" }, stderr);
      };
    assert.equal(child.exitCode, null, stderr);
    await delay(25);
  }
  assert.fail(`installer did not reach ${boundary}: ${stderr}`);
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function refused(result, message) {
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, message);
}

test("first install in both scopes and rejection of an older lock", onDarwin, async (t) => {
  // /tmp resolves through a symlink to a root-owned sticky directory.
  const f = await fixture(t, "/tmp");
  const project = join("/tmp", basename(f.dir), "project");
  assert.equal(ok(f.run({ project })), `${f.active}\n`);
  await f.assertPreview();
  const personal = join(f.home, ".claude", "skills", "wash");
  assert.equal(ok(f.run({ scope: "personal" })), `${personal}\n`);
  assert.equal(await readFile(join(personal, "SKILL.md"), "utf8"), preview["SKILL.md"]);
  refused(f.run(), /exists; pass --force/);
  await mkdir(f.lock);
  await writeFile(join(f.lock, "owner"), "synthetic older installer\n");
  for (const config of [{ force: true }, { recover: true }]) {
    refused(f.run(config), /unrecognized installer lock/);
  }
  assert.equal(await readFile(join(f.lock, "owner"), "utf8"), "synthetic older installer\n");
  await f.assertPreview();
});

test("unavailable guard refuses replacement and recovery", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const inject = intercept('if (operation === "lock") return { status: 74 };');
  for (const config of [{ force: true }, { recover: true }]) {
    refused(f.run({ ...config, inject }), /safe installer guard unavailable/);
  }
  assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
  const supportEntries = await readdir(f.support);
  assert.deepEqual(supportEntries, ["guard-v1"]);
});

test("destination guard refuses before writes or npm bundling", onDarwin, async (t) => {
  const f = await fixture(t);
  const { scripts } = JSON.parse(await readFile(packageFile, "utf8"));
  await writeFile(
    join(f.dir, "package.json"),
    JSON.stringify({
      scripts: {
        "install:skill": scripts["install:skill"],
        bundle: "node bundle.mjs",
      },
    }),
  );
  await writeFile(
    join(f.dir, "bundle.mjs"),
    'import { writeFileSync } from "node:fs"; writeFileSync("build/bundle-ran", "ran");',
  );
  const npm = process.env.npm_execpath;
  const runPublic = (inject) =>
    spawnSync(
      npm ? process.execPath : "npm",
      [
        ...(npm ? [npm] : []),
        "run",
        "install:skill",
        "--",
        "--scope",
        "project",
        "--project-dir",
        f.work,
        "--force",
      ],
      {
        cwd: f.dir,
        env: {
          ...f.env,
          PATH: [dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"].join(delimiter),
          NODE_OPTIONS: inject ? `--import=${inject}` : "",
          npm_config_cache: join(f.dir, "npm-cache"),
          npm_config_userconfig: join(f.home, ".npmrc"),
          npm_config_globalconfig: join(f.home, "npmrc-global"),
          npm_config_offline: "true",
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
  const build = join(f.dir, "build");
  const before = await snapshot(build);
  for (const leaf of [f.work, dirname(f.skills), f.skills, f.support]) {
    if (leaf !== f.work) {
      await mkdir(leaf, { mode: 0o700 });
      if (leaf === f.skills) await f.seedLegacy();
    }
    const inject = intercept(`
      if (operation === "check-apfs" && from === ${JSON.stringify(leaf)})
        return { status: 1, stderr: "synthetic APFS guard refusal" };
    `);
    const project = await snapshot(f.work);
    refused(f.run({ force: true, inject }), /synthetic APFS guard refusal/);
    const result = runPublic(inject);
    assert.equal(result.status, 1, result.error ?? result.stderr);
    assert.match(result.stderr, /synthetic APFS guard refusal/);
    assert.doesNotMatch(result.stdout, /^> node bundle\.mjs$/m);
    assert.deepEqual(await snapshot(f.work), project);
    assert.deepEqual(await snapshot(build), before);
  }
  const nonDarwin = runPublic(
    preload('Object.defineProperty(process, "platform", { value: "linux" });'),
  );
  assert.equal(nonDarwin.status, 1, nonDarwin.error ?? nonDarwin.stderr);
  assert.match(nonDarwin.stderr, /^install:skill preflight: .* local APFS volume\.$/m);
  assert.doesNotMatch(nonDarwin.stdout, /^> node bundle\.mjs$/m);
  assert.deepEqual(await snapshot(build), before);
  await assert.rejects(lstat(f.guard), { code: "ENOENT" });
  ok(runPublic());
  assert.equal(await readFile(join(build, "bundle-ran"), "utf8"), "ran");
  await f.assertPreview();
});

test("non-Darwin refuses first install, replacement and recovery without writes", async (t) => {
  const f = await fixture(t);
  const inject = preload('Object.defineProperty(process, "platform", { value: "linux" });');
  const error = /safe installer unavailable on this platform/;
  refused(f.run({ inject }), error);
  await assert.rejects(lstat(join(f.work, ".claude")), { code: "ENOENT" });
  await mkdir(f.active, { recursive: true });
  const before = await snapshot(f.work);
  for (const config of [{}, { force: true }, { recover: true }]) {
    refused(f.run({ ...config, inject }), error);
    assert.deepEqual(await snapshot(f.work), before);
  }
});

test("Windows explicitly refuses installation when private support cannot be verified", async (t) => {
  const f = await fixture(t);
  const inject =
    process.platform === "win32"
      ? undefined
      : preload('Object.defineProperty(process, "platform", { value: "win32" });');
  refused(f.run({ inject }), /safe installer unavailable on Windows/);
  await assert.rejects(lstat(join(f.work, ".claude")), { code: "ENOENT" });
  await f.seedLegacy();
  refused(f.run({ force: true, inject }), /safe installer unavailable on Windows/);
  assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
  await assert.rejects(lstat(f.support), { code: "ENOENT" });
});

test("caught promotion failure restores the previous install", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const inject = intercept(`
    if (operation === "move" && from === ${JSON.stringify(f.staged)}) {
      return { status: 1, stderr: "synthetic promotion failure" };
    }
  `);
  refused(f.run({ force: true, inject }), /synthetic promotion failure/);
  assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
  assert.deepEqual(await readdir(f.support), ["guard-v1"]);
  ok(f.run({ force: true }));
  await f.assertPreview();
});

test("promotion leaves an unexpectedly occupied destination in place", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const evidence = join(f.dir, "occupied-destination");
  const inject = intercept(`
    if (operation === "move" && from === ${JSON.stringify(f.staged)}) {
      fs.mkdirSync(to);
      const ino = String(fs.lstatSync(to, { bigint: true }).ino);
      const result = spawnSync(command, args, options);
      fs.writeFileSync(${JSON.stringify(evidence)}, JSON.stringify({ ino, stderr: result.stderr }));
      return result;
    }
  `);
  refused(f.run({ force: true, inject }), /rollback incomplete/);
  assert.deepEqual(await readdir(f.active), []);
  const { ino, stderr } = JSON.parse(await readFile(evidence, "utf8"));
  assert.match(stderr, /File exists/);
  assert.equal(String((await lstat(f.active, { bigint: true })).ino), ino);
  const before = await snapshot(join(f.work, ".claude"));
  refused(f.run({ recover: true }), /unrecognized active installation/);
  assert.deepEqual(await snapshot(join(f.work, ".claude")), before);
  assert.equal(await readFile(join(f.previous, "SKILL.md"), "utf8"), legacy);
});

test(
  "admission leaves an unexpectedly occupied pending directory in place",
  onDarwin,
  async (t) => {
    const f = await fixture(t);
    await f.seedLegacy();
    const original = await snapshot(f.active);
    const evidence = join(f.dir, "occupied-pending");
    const inject = intercept(`
    if (operation === "move" && to === ${JSON.stringify(f.pending)}) {
      fs.mkdirSync(to, { mode: 0o700 });
      fs.writeFileSync(to + "/sentinel", "unrelated pending data");
      fs.writeFileSync(${JSON.stringify(evidence)}, String(fs.lstatSync(to, { bigint: true }).ino));
    }
  `);
    refused(f.run({ force: true, inject }), /File exists/);
    const pending = await lstat(f.pending, { bigint: true });
    assert.equal(String(pending.ino), await readFile(evidence, "utf8"));
    assert.equal(await readFile(join(f.pending, "sentinel"), "utf8"), "unrelated pending data");
    assert.deepEqual(await snapshot(f.active), original);
    const name = (await readdir(f.support)).find((name) => name.startsWith("prepare-"));
    assert.ok(name);
    const preparation = join(f.support, name);
    const info = await lstat(preparation, { bigint: true });
    const record = JSON.parse(await readFile(join(preparation, "journal.json"), "utf8"));
    assert.equal(record.transaction, `${info.dev}:${info.ino}`);
    const before = await snapshot(f.work);
    const result = f.run({ recover: true });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /missing or unsafe journal/);
    assert.deepEqual(await snapshot(f.work), before);
  },
);

test(
  "refuse a writable canonical ancestor before creating installer state",
  onDarwin,
  async (t) => {
    const f = await fixture(t);
    await chmod(f.dir, 0o770);
    const project = join(f.dir, "alias", "project");
    await symlink(f.dir, dirname(project));
    refused(f.run({ project }), /unsafe installer ancestry/);
    await assert.rejects(lstat(join(f.work, ".claude")), { code: "ENOENT" });
  },
);

test("refuse an ACL granting access above the selected scope", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const acl = spawnSync("/bin/chmod", ["+a", "everyone allow list", f.dir], {
    env: f.env,
    encoding: "utf8",
  });
  assert.equal(acl.status, 0, acl.stderr);
  refused(f.run({ force: true }), /protected from access granted by ACLs/);
  assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
  await assert.rejects(lstat(f.support), { code: "ENOENT" });
});

test(
  "refuse a substituted move parent before moving the previous installation",
  onDarwin,
  async (t) => {
    const f = await fixture(t);
    await f.seedLegacy();
    const detached = join(f.dir, "detached-skills");
    const inject = intercept(`
    if (operation === "move" && from === ${JSON.stringify(f.active)}) {
      fs.renameSync(${JSON.stringify(f.skills)}, ${JSON.stringify(detached)});
      fs.mkdirSync(${JSON.stringify(f.skills)});
      fs.renameSync(${JSON.stringify(join(detached, "wash"))}, from);
    }
  `);
    refused(f.run({ force: true, inject }), /installer directory identity changed/);
    assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
    await assert.rejects(lstat(f.previous), { code: "ENOENT" });
    assert.equal(await readFile(join(f.staged, "SKILL.md"), "utf8"), preview["SKILL.md"]);
  },
);

test("refuse a substituted move source within the expected parent", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const detached = join(f.dir, "detached-skill");
  const inject = intercept(`
    if (operation === "move" && from === ${JSON.stringify(f.active)}) {
      fs.renameSync(from, ${JSON.stringify(detached)});
      fs.mkdirSync(from);
      fs.writeFileSync(from + "/sentinel", "synthetic unrelated directory");
    }
  `);
  refused(f.run({ force: true, inject }), /installer move source identity changed/);
  assert.equal(await readFile(join(detached, "SKILL.md"), "utf8"), legacy);
  assert.equal(await readFile(join(f.active, "sentinel"), "utf8"), "synthetic unrelated directory");
  await assert.rejects(lstat(f.previous), { code: "ENOENT" });
});

for (const recover of [true, false]) {
  test(
    `SIGKILL during staging permits ${recover ? "recovery and retry" : "direct retry"}`,
    onDarwin,
    async (t) => {
      const f = await fixture(t);
      await f.seedLegacy();
      const original = await snapshot(f.active);
      const kill = await stopAt(t, f, "during-staging");
      const name = (await readdir(f.support)).find((name) => name.startsWith("prepare-"));
      assert.ok(name);
      const preparation = join(f.support, name);
      assert.equal((await lstat(preparation)).mode & 0o077, 0);
      assert.equal((await lstat(join(preparation, "staged"))).mode & 0o7777, 0o777);
      await assert.rejects(lstat(join(preparation, "journal.json")), { code: "ENOENT" });
      await assert.rejects(lstat(f.pending), { code: "ENOENT" });
      refused(f.run({ recover: true }), /installer is busy/);
      await kill();
      assert.deepEqual(await snapshot(f.active), original);
      const retained = await snapshot(preparation);
      if (recover) {
        const result = f.run({ recover: true });
        assert.equal(ok(result), `no interrupted installation at ${f.active}\n`);
        assert.ok(result.stderr.includes(preparation));
        assert.deepEqual(await snapshot(f.active), original);
        assert.deepEqual(await snapshot(preparation), retained);
        await assert.rejects(lstat(f.lock), { code: "ENOENT" });
      }
      const retried = f.run({ force: true });
      assert.match(ok(retried), /previous installation retained/);
      assert.ok(retried.stderr.includes(preparation));
      assert.deepEqual(await snapshot(preparation), retained);
      await f.assertPreview();
    },
  );
}

test(
  "a preparation with a previous install is preserved and blocks recovery",
  onDarwin,
  async (t) => {
    const f = await fixture(t);
    await f.seedLegacy();
    const kill = await stopAt(t, f, "during-staging");
    await kill();
    const name = (await readdir(f.support)).find((name) => name.startsWith("prepare-"));
    const preparation = join(f.support, name);
    await mkdir(join(preparation, "previous"));
    const before = await snapshot(f.work);
    refused(f.run({ recover: true }), /unexpected installer state/);
    refused(f.run({ force: true }), /unexpected installer state/);
    assert.deepEqual(await snapshot(f.work), before);
  },
);

for (const boundary of ["before-move", "after-move", "after-promotion"]) {
  test(`recover after SIGKILL at ${boundary}`, onDarwin, async (t) => {
    const f = await fixture(t);
    await f.seedLegacy();
    const kill = await stopAt(t, f, boundary);
    const guard = await lstat(f.guard, { bigint: true });
    assert.equal((await lstat(f.lock, { bigint: true })).ino, guard.ino);
    const pausedJournal = await readFile(f.journal, "utf8");
    const { archive, transaction } = JSON.parse(pausedJournal);
    const pending = await lstat(f.pending, { bigint: true });
    assert.equal(transaction, `${pending.dev}:${pending.ino}`);
    if (boundary === "before-move") {
      assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
      await assert.rejects(lstat(f.previous), { code: "ENOENT" });
    } else {
      assert.equal(await readFile(join(f.previous, "SKILL.md"), "utf8"), legacy);
      if (boundary === "after-move") await assert.rejects(lstat(f.active), { code: "ENOENT" });
      else await f.assertPreview();
    }
    for (const config of [{ force: true }, { recover: true }]) {
      refused(f.run(config), /installer is busy/);
    }
    // Historical installer acquires with mkdir(lock); this must also fail.
    await assert.rejects(mkdir(f.lock, { mode: 0o700 }), { code: "EEXIST" });
    assert.equal(await readFile(f.journal, "utf8"), pausedJournal);
    await kill();
    refused(f.run({ force: true }), /interrupted transaction.*recover/);
    if (boundary === "after-move") {
      // Recovery can finish using the verified journal even if the build is gone.
      await rename(f.source, `${f.source}-away`);
      const killRecovery = await stopAt(t, f, "after-promotion", true);
      refused(f.run({ force: true }), /installer is busy/);
      refused(f.run({ recover: true }), /installer is busy/);
      await killRecovery();
    }
    const retained = join(f.support, archive, "previous");
    assert.equal(
      ok(f.run({ recover: true })),
      `${f.active}\nprevious installation retained at ${retained}\n`,
    );
    await f.assertPreview();
    assert.equal(await readFile(join(retained, "SKILL.md"), "utf8"), legacy);
    const entries = (await readdir(f.support)).sort();
    assert.deepEqual(entries, ["guard-v1", archive].sort());
    assert.equal(ok(f.run({ recover: true })), `no interrupted installation at ${f.active}\n`);
    assert.deepEqual((await readdir(f.support)).sort(), entries);
    await f.assertPreview();
    if (boundary === "after-move") await rename(`${f.source}-away`, f.source);
    ok(f.run({ force: true }));
    await f.assertPreview();
    assert.equal((await lstat(f.guard, { bigint: true })).ino, guard.ino);
  });
}

test("recover after SIGKILL between bookkeeping and bridge cleanup", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const kill = await stopAt(t, f, "after-bookkeeping");
  await f.assertPreview();
  await assert.rejects(lstat(f.pending), { code: "ENOENT" });
  const archive = (await readdir(f.support)).find((name) => name.startsWith("install-"));
  assert.equal(await readFile(join(f.support, archive, "previous", "SKILL.md"), "utf8"), legacy);
  refused(f.run({ recover: true }), /installer is busy/);
  await kill();
  await assert.rejects(mkdir(f.lock, { mode: 0o700 }), { code: "EEXIST" });
  assert.equal(ok(f.run({ recover: true })), `no interrupted installation at ${f.active}\n`);
  assert.deepEqual((await readdir(f.support)).sort(), ["guard-v1", archive].sort());
  await f.assertPreview();
});

const damage = {
  "missing journal": async (f) => rm(f.journal),
  "invalid metadata": async (f) => writeFile(f.journal, '{"version":1}'),
  "mismatched scope": async (f) => {
    const record = JSON.parse(await readFile(f.journal, "utf8"));
    await writeFile(f.journal, JSON.stringify({ ...record, scope: "personal" }));
  },
  "unexpected file": async (f) => writeFile(join(f.pending, "sentinel"), "unknown data\n"),
  "different target": async (f) => {
    await mkdir(f.active);
    await writeFile(join(f.active, "sentinel"), "unrelated target\n");
  },
  "changed preview": async (f) => {
    const changed = "different preview\n";
    await writeFile(join(f.staged, "SKILL.md"), changed);
    const sums = join(f.staged, "SHA256SUMS");
    await writeFile(
      sums,
      (await readFile(sums, "utf8")).replace(checksum(preview["SKILL.md"]), checksum(changed)),
    );
  },
  "symlinked preview": async (f) => {
    await rename(f.staged, join(f.dir, "untouched-preview"));
    await symlink(join(f.dir, "untouched-preview"), f.staged);
  },
};

async function snapshot(root) {
  const result = [];
  for (const name of (await readdir(root)).sort()) {
    const path = join(root, name);
    const info = await lstat(path, { bigint: true });
    result.push([
      name,
      info.ino,
      info.mode,
      info.mtimeNs,
      info.isDirectory()
        ? await snapshot(path)
        : info.isFile()
          ? checksum(await readFile(path))
          : null,
    ]);
  }
  return result;
}

for (const [label, mutate] of Object.entries(damage)) {
  test(`recovery refuses ${label} without changing data`, onDarwin, async (t) => {
    const f = await fixture(t);
    await f.seedLegacy();
    const kill = await stopAt(t, f, "after-move");
    await kill();
    await mutate(f);
    const before = await snapshot(join(f.work, ".claude"));
    const result = f.run({ recover: true });
    refused(result, /journal|unexpected files|unrecognized active|irreconcilable|refusing symlink/);
    assert.ok(result.stderr.includes(f.work));
    assert.deepEqual(await snapshot(join(f.work, ".claude")), before);
    assert.equal(await readFile(join(f.previous, "SKILL.md"), "utf8"), legacy);
  });
}

test("verify trusted bundle before moving the active installation", onDarwin, async (t) => {
  const f = await fixture(t);
  await f.seedLegacy();
  const extra = join(f.source, "unexpected");
  await writeFile(extra, "unknown source data\n");
  refused(f.run({ force: true }), /unexpected preview entry/);
  assert.equal(await readFile(join(f.active, "SKILL.md"), "utf8"), legacy);
  assert.equal(await readFile(extra, "utf8"), "unknown source data\n");
  assert.deepEqual(await readdir(f.support), ["guard-v1"]);
  await rm(extra);
  ok(f.run({ force: true }));
  await f.assertPreview();
});
