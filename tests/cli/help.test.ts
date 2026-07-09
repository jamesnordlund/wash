import { describe, it, expect, vi } from "vitest";
import { run } from "../../src/cli/index.js";
import { HELP_TEXT, VERSION } from "../../src/cli/args.js";

function captureStdout() {
  const lines: string[] = [];
  const spy = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      lines.push(chunk.toString());
      return true;
    });
  return { lines, restore: () => spy.mockRestore() };
}

const silentDeps = {
  logger: { info() {}, warn() {}, error() {} },
};

describe("--help / --version", () => {
  it("--help prints every flag and exits 0", async () => {
    const { lines, restore } = captureStdout();
    const code = await run(["--help"], silentDeps);
    restore();
    expect(code).toBe(0);
    const out = lines.join("");
    for (const flag of [
      "--mode", "--turn", "--conservative", "--aggressive",
      "--hint", "--since", "--before", "--after", "--keep", "--avoid",
      "--input", "--output-dir", "--dry-run", "--review", "--force",
      "--heuristics-only", "--no-model",
      "--rewrite-happy-path", "--distill-prefix", "--distill-all",
      "--compress-prefix", "--provider",
      "--help", "--version", "--token-cap", "--resume-smoke-test",
    ]) {
      expect(out).toContain(flag);
    }
    expect(out).toContain(HELP_TEXT.slice(0, 20));
  });

  it("--version prints the version and exits 0", async () => {
    const { lines, restore } = captureStdout();
    const code = await run(["--version"], silentDeps);
    restore();
    expect(code).toBe(0);
    expect(lines.join("").trim()).toBe(VERSION);
  });

  it("an unknown flag is a usage error (exit 4)", async () => {
    const code = await run(["--bogus"], silentDeps);
    expect(code).toBe(4);
  });
});
