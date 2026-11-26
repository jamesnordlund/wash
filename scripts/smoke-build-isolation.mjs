import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.env.npm_execpath;
const sdk = process.argv[2] && resolve(process.argv[2]);
const launchOnly = process.argv[3] === "--launch-only";
assert(
  npm && (process.argv.length <= 3 || (sdk && launchOnly && process.argv.length === 4)),
  "Usage: npm run smoke:build-isolation -- [Pi 1.6.0 package directory [--launch-only]]",
);

const pi = join(root, "build", "pi");
const skill = join(root, "build", "skill", "wash");
const piFiles = [
  "LICENSE",
  "extension.ts",
  "package.json",
  "review-ui.ts",
  "runtime/pi/command.js",
  "runtime/pi/native-context.js",
  "runtime/pi/session.js",
  "schemas/wash-audit.v2.schema.json",
];
const skillFiles = [
  "LICENSE",
  "SHA256SUMS",
  "SKILL.md",
  "bundle.json",
  "package.json",
  "runtime/cli/bin.js",
  "runtime/session-discovery/preview.js",
  "scripts/run.mjs",
];

async function inventory(dir, expected) {
  assert((await lstat(dir)).isDirectory(), `Expected a bundle directory at ${dir}`);
  const files = new Map();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    assert(entry.isFile(), `Unexpected artifact entry ${path}`);
    files.set(
      relative(dir, path).split(sep).join("/"),
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  assert.deepEqual([...files.keys()].sort(), expected, `Unexpected inventory at ${dir}`);
  return files;
}

const temp = await realpath(await mkdtemp(join(tmpdir(), "wash-build-isolation-")));
try {
  const home = join(temp, "home");
  const work = join(temp, "project");
  await mkdir(home);
  await mkdir(work);
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    PATHEXT: process.env.PATHEXT,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    npm_config_cache: join(temp, "npm-cache"),
    npm_config_userconfig: join(home, ".npmrc"),
    npm_config_globalconfig: join(home, "npmrc-global"),
    npm_config_offline: "true",
  };
  const run = (...args) =>
    execFileSync(process.execPath, [npm, "run", ...args], { cwd: root, env, stdio: "inherit" });

  if (!launchOnly) {
    run("bundle:pi");
    const firstPi = await inventory(pi, piFiles);
    // verify ends with smoke:skill, which invokes the Claude build.
    run("smoke:skill");
    assert.deepEqual(await inventory(pi, piFiles), firstPi, "verify build changed the Pi bundle");

    const firstSkill = await inventory(skill, skillFiles);
    run("bundle:pi");
    assert.deepEqual(
      await inventory(skill, skillFiles),
      firstSkill,
      "Pi build changed the Claude bundle",
    );

    console.log(
      "Build isolation passed in both CI workflow orders using bundle:pi and the verify build path (smoke:skill)",
    );

    const secondPi = await inventory(pi, piFiles);
    if (process.platform === "darwin") {
      run("install:skill", "--", "--scope", "project", "--project-dir", work);
      assert.deepEqual(
        await inventory(pi, piFiles),
        secondPi,
        "Claude install changed the Pi bundle",
      );
      assert.deepEqual(
        await inventory(join(work, ".claude", "skills", "wash"), skillFiles),
        await inventory(skill, skillFiles),
        "Installed skill differs from the Claude bundle",
      );
      console.log("Claude install isolation passed");
    } else {
      const result = spawnSync(
        process.execPath,
        [npm, "run", "install:skill", "--", "--scope", "project", "--project-dir", work],
        { cwd: root, env, encoding: "utf8" },
      );
      if (result.error) throw result.error;
      assert.equal(result.status, 1, result.stderr || result.stdout);
      assert.match(
        result.stderr,
        /^install:skill preflight: run this command on macOS with the install destination on a local APFS volume\.$/m,
      );
      assert.doesNotMatch(result.stdout, /^> .* bundle$/m, "Refused Claude install ran the bundle");
      assert.deepEqual(await readdir(work), [], "Refused Claude install changed the project");
      assert.deepEqual(
        await inventory(pi, piFiles),
        secondPi,
        "Refused Claude install changed the Pi bundle",
      );
      assert.deepEqual(
        await inventory(skill, skillFiles),
        firstSkill,
        "Refused Claude install changed the Claude bundle",
      );
      console.log("Claude install refused before bundling on non-Darwin");
    }
  }

  if (sdk) {
    if (launchOnly) await inventory(pi, piFiles);
    const version = JSON.parse(await readFile(join(sdk, "package.json"), "utf8")).version;
    assert.equal(version, "1.6.0");
    const output = execFileSync(
      process.execPath,
      [
        join(sdk, "dist", "bundle", "cli.js"),
        "--offline",
        "--no-session",
        "--no-tools",
        "--no-extensions",
        "--no-mcp",
        "--no-approve",
        "--no-context-files",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--mode",
        "rpc",
        "-e",
        join(pi, "extension.ts"),
      ],
      {
        cwd: work,
        env: { ...env, PI_CODING_AGENT_DIR: join(temp, "pi-agent") },
        input: '{"type":"get_commands"}\n',
        encoding: "utf8",
        timeout: 15_000,
      },
    );
    const reply = output
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((message) => message.type === "response" && message.command === "get_commands");
    assert.equal(reply?.success, true, output);
    assert(
      reply.data.commands.some(({ name, source }) => name === "wash" && source === "extension"),
    );
    console.log("Pi 1.6.0 loaded /wash from the preserved build/pi/extension.ts");
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
