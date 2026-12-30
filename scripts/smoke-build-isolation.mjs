import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const modules = [
  "cli/bin",
  "cli/claude",
  "cli/codex",
  "cli/interactive",
  "cli/review",
  "pi/native-context",
  "pi/session",
  "review",
];
const files = [];
for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  assert(entry.isFile(), "Unexpected non-file in dist");
  files.push(relative(dist, join(entry.parentPath, entry.name)).split(sep).join("/"));
}
assert.deepEqual(
  files.sort(),
  modules.flatMap((name) => [name + ".js", name + ".js.map", name + ".d.ts"]).sort(),
);

const temp = await mkdtemp(join(tmpdir(), "wash-cli-"));
try {
  const cwd = join(temp, "workspace");
  const home = join(temp, "home");
  const bin = join(temp, "empty-bin");
  for (const dir of [cwd, home, bin]) await mkdir(dir);
  const env = {
    PATH: bin,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
  };
  const id = "12345678-0000-4000-8000-123456789abc";
  const cli = join(dist, "cli/bin.js");
  function rejected(args, reason) {
    const result = spawnSync(process.execPath, args, {
      cwd,
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
  }

  rejected([cli, "preview", id], /^Usage: .*claude SESSION_UUID\n +.*codex THREAD_UUID/);
  for (const host of ["claude", "codex"]) {
    rejected([cli, host, id], /^Wash needs a private interactive terminal/);
  }

  // Exercise dispatch and real module imports, not a real terminal or installed host.
  const tty =
    "--import=data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=process.stderr.isTTY=true";
  rejected(
    [tty, cli, "claude", id],
    /^Wash: Claude executable unavailable on PATH\. No fork; correction unsent\./,
  );
  rejected(
    [tty, cli, "codex", id],
    /^Wash: Codex App Server unavailable\. No fork; correction unsent\./,
  );
  for (const dir of [cwd, home, bin]) assert.deepEqual(await readdir(dir), []);
  console.log("Shipping inventory and offline Claude/Codex command refusals passed.");
} finally {
  await rm(temp, { recursive: true, force: true });
}
