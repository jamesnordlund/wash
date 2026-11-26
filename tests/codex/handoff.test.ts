import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const marketplace = new URL("../../packages/codex-handoff/", import.meta.url);
const plugin = new URL("wash-handoff/", marketplace);
const skill = new URL("skills/wash-handoff/", plugin);

async function files(dir: URL) {
  return (await readdir(dir)).sort();
}

async function json(file: URL) {
  return JSON.parse(await readFile(file, "utf8"));
}

describe("Codex manual handoff package", () => {
  it("contains only local plugin metadata and one skill", async () => {
    expect(await files(marketplace)).toEqual([".agents", "wash-handoff"]);
    expect(await files(new URL(".agents/", marketplace))).toEqual(["plugins"]);
    expect(await files(new URL(".agents/plugins/", marketplace))).toEqual(["marketplace.json"]);
    expect(await files(plugin)).toEqual([".codex-plugin", "skills"]);
    expect(await files(new URL(".codex-plugin/", plugin))).toEqual(["plugin.json"]);
    expect(await files(new URL("skills/", plugin))).toEqual(["wash-handoff"]);
    expect(await files(skill)).toEqual(["SKILL.md"]);
    const manifest = await json(new URL(".codex-plugin/plugin.json", plugin));
    expect(Object.keys(manifest).sort()).toEqual(["description", "name", "skills", "version"]);
    expect(manifest).toMatchObject({ name: "wash-handoff", skills: "./skills/" });
    const catalog = await json(new URL(".agents/plugins/marketplace.json", marketplace));
    expect(catalog.plugins).toHaveLength(1);
    expect(catalog.plugins[0]).toMatchObject({
      name: manifest.name,
      source: { source: "local", path: "./wash-handoff" },
    });
  });

  it("identifies the draft as manual and tells the operator to paste it", async () => {
    const prompt = await readFile(new URL("SKILL.md", skill), "utf8");
    expect(prompt).toMatch(/^---\nname: wash-handoff\n/);
    expect(prompt).toContain("Manual handoff — no clone created.");
    expect(prompt).toContain("Do not call tools");
    expect(prompt).toContain("paste the block into a fresh Codex chat themselves");
  });
});
