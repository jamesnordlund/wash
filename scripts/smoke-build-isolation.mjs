import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  lstat,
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
  const directories = new Set(
    expected.flatMap((path) => {
      const parts = path.split("/");
      return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
    }),
  );
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const artifact = relative(dir, path).split(sep).join("/");
    if (entry.isDirectory()) {
      assert(directories.has(artifact), `Unexpected artifact directory ${artifact}`);
      continue;
    }
    assert(entry.isFile(), `Unexpected artifact entry ${artifact}`);
    files.set(
      artifact,
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  assert.deepEqual([...files.keys()].sort(), expected, `Unexpected inventory at ${dir}`);
  return files;
}

async function piInventory() {
  const files = await inventory(pi, piFiles);
  const metadata = JSON.parse(await readFile(join(pi, "package.json"), "utf8"));
  const rootMetadata = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(pi, "bundle.json"), "utf8"));
  assert.deepEqual(manifest, {
    artifact_kind: "pi-extension",
    name: metadata.name,
    version: rootMetadata.version,
    node: rootMetadata.engines.node,
    profile: "pi-1.6.0-macos-operator-tui",
    source_commit: execFileSync("git", ["--no-optional-locks", "rev-parse", "--verify", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    source_dirty:
      execFileSync(
        "git",
        ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "-z"],
        { cwd: root },
      ).length !== 0,
    peer_dependencies: metadata.peerDependencies,
  });
  assert.equal(metadata.version, rootMetadata.version);
  assert.deepEqual(metadata.peerDependencies, {
    "@earendil-works/pi-coding-agent": "1.6.0",
  });
  const checksums = `${piFiles
    .filter((path) => path !== "SHA256SUMS")
    .sort()
    .map((path) => `${files.get(path)}  ${path}`)
    .join("\n")}\n`;
  assert.equal(await readFile(join(pi, "SHA256SUMS"), "utf8"), checksums);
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
    const firstPi = await piInventory();
    // verify ends with smoke:skill, which invokes the Claude build.
    run("smoke:skill");
    assert.deepEqual(await piInventory(), firstPi, "verify build changed the Pi bundle");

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

    const secondPi = await piInventory();
    if (process.platform === "darwin") {
      run("install:skill", "--", "--scope", "project", "--project-dir", work);
      assert.deepEqual(await piInventory(), secondPi, "Claude install changed the Pi bundle");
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
        await piInventory(),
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

    const builderFixture = join(temp, "builder-fixture");
    await mkdir(builderFixture);
    await mkdir(join(builderFixture, "packages"));
    for (const directory of ["scripts", "packages/pi", "src", "schemas"])
      await cp(join(root, directory), join(builderFixture, directory), { recursive: true });
    for (const file of [".gitignore", "LICENSE", "package.json", "tsconfig.json"])
      await cp(join(root, file), join(builderFixture, file));
    await symlink(
      join(root, "node_modules"),
      join(builderFixture, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    execFileSync("git", ["init", "-q", "--template="], { cwd: builderFixture, env });
    execFileSync("git", ["config", "user.email", "wash-builder@example.invalid"], {
      cwd: builderFixture,
      env,
    });
    execFileSync("git", ["config", "user.name", "Wash Builder Smoke"], {
      cwd: builderFixture,
      env,
    });
    execFileSync("git", ["add", "--all"], { cwd: builderFixture, env });
    execFileSync("git", ["commit", "-q", "-m", "builder fixture"], {
      cwd: builderFixture,
      env,
    });
    execFileSync("git", ["config", "status.showUntrackedFiles", "no"], {
      cwd: builderFixture,
      env,
    });
    const hiddenSource = "packages/pi/hidden-untracked-source.ts";
    await writeFile(join(builderFixture, hiddenSource), "export {};\n");
    assert.equal(
      execFileSync("git", ["--no-optional-locks", "status", "--porcelain=v1", "-z"], {
        cwd: builderFixture,
        env,
      }).length,
      0,
      "Git fixture did not hide the untracked source through configuration",
    );
    const fullStatus = execFileSync(
      "git",
      ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all", "-z"],
      { cwd: builderFixture, env },
    );
    assert(
      fullStatus.includes(Buffer.from(`?? ${hiddenSource}\0`)),
      "Explicit full-untracked status did not expose the hidden source",
    );
    const builderOutput = execFileSync(
      process.execPath,
      [join(builderFixture, "scripts/build-pi.mjs")],
      { cwd: builderFixture, env, encoding: "utf8" },
    );
    assert.equal(
      JSON.parse(await readFile(join(builderFixture, "build/pi/bundle.json"), "utf8")).source_dirty,
      true,
      "Pi manifest ignored an untracked source hidden by Git configuration",
    );
    assert.equal(builderOutput, "build/pi\n", "Pi builder printed an absolute output path");
    const stableFixtureBundle = await inventory(join(builderFixture, "build/pi"), piFiles);
    const trackedMetadataPath = join(builderFixture, "packages/pi/package.json");
    const trackedMetadata = await readFile(trackedMetadataPath, "utf8");
    const mutationBuild = spawn(process.execPath, [join(builderFixture, "scripts/build-pi.mjs")], {
      cwd: builderFixture,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let mutationStdout = "";
    let mutationStderr = "";
    mutationBuild.stdout.on("data", (chunk) => (mutationStdout += chunk));
    mutationBuild.stderr.on("data", (chunk) => (mutationStderr += chunk));
    let mutationFinished = false;
    const mutationResult = new Promise((resolve, reject) => {
      mutationBuild.once("error", reject);
      mutationBuild.once("close", (code, signal) => {
        mutationFinished = true;
        resolve({ code, signal });
      });
    });
    let stagingFound = false;
    for (let attempt = 0; attempt < 2_000 && !stagingFound && !mutationFinished; attempt += 1) {
      stagingFound = (await readdir(join(builderFixture, "build"))).some((entry) =>
        entry.startsWith(".pi-stage-"),
      );
      if (!stagingFound) await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert(stagingFound, "Pi builder did not create a private staging directory");
    await writeFile(trackedMetadataPath, `${trackedMetadata} `);
    const mutationOutcome = await mutationResult;
    assert.notEqual(
      mutationOutcome.code,
      0,
      `Pi builder accepted a source mutation:\n${mutationStdout}${mutationStderr}`,
    );
    assert.match(mutationStderr, /Pi source status changed during build/);
    assert.deepEqual(
      await inventory(join(builderFixture, "build/pi"), piFiles),
      stableFixtureBundle,
      "Rejected source mutation replaced the prior Pi bundle",
    );
  }

  if (sdk) {
    if (launchOnly) await piInventory();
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
