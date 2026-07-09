import { describe, it, expect } from "vitest";
import { join } from "node:path";
import {
  encodeCwd,
  resolveProjectSessionDir,
} from "../../src/session-discovery/index.js";

describe("encodeCwd + resolveProjectSessionDir", () => {
  it("encodes the example /a/b.c -> -a-b-c", () => {
    expect(encodeCwd("/a/b.c")).toBe("-a-b-c");
  });

  it("encodes underscores and separators uniformly", () => {
    expect(encodeCwd("/Users/me/my_project")).toBe("-Users-me-my-project");
  });

  it("handles Windows-style separators and drive colons portably (no POSIX assumption)", () => {
    expect(encodeCwd("C:\\Users\\me\\proj")).toBe("C--Users-me-proj");
  });

  it("builds the project dir under the injected homeDir (portable, not hardcoded)", () => {
    const home = join("home", "user");
    const dir = resolveProjectSessionDir("/a/b", home);
    expect(dir).toBe(join(home, ".claude", "projects", "-a-b"));
  });
});
