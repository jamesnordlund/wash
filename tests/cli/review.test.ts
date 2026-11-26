import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { run } from "../../src/cli/index.js";
import { stageInput, tempCwd, baseDeps } from "./helpers.js";

function captureStdout() {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(chunk.toString());
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

const MEDIUM_CANDIDATES = [
  { idealIndex: 2, confidence: "medium" as const, summary: "onset a", evidence: ["ea"] },
  { idealIndex: 3, confidence: "medium" as const, summary: "onset b", evidence: ["eb"] },
];

describe("--review and non-high-confidence gating", () => {
  it("--review shows the boundary + >=2 candidates + tail, and blocks on confirm", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, { boundaryCandidates: MEDIUM_CANDIDATES });

    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--review"], deps);
    restore();

    expect(code).toBe(0);
    const out = deps.lines.join("\n");
    expect(out).toContain("review: confirm before writing");
    // >=2 alternative boundaries surfaced.
    expect(out).toContain("alternative boundary(ies)");
    expect(out).toMatch(/\[conservative\]|\[aggressive\]/);
    // The proposed replacement tail is shown.
    expect(out).toContain("proposed replacement tail");

    await cleanIn();
    await cleanCwd();
  });

  it("declining the review confirmation writes nothing (exit 3)", async () => {
    const { dir, originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, { boundaryCandidates: MEDIUM_CANDIDATES });
    deps.confirmReview = () => Promise.resolve(false);

    const { lines: stdout, restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--review"], deps);
    restore();

    expect(code).toBe(3);
    expect(stdout.join("")).toBe("");
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
    expect(await readdir(join(dir, "project"))).toEqual(["sess.jsonl"]);

    await cleanIn();
    await cleanCwd();
  });

  it("low confidence (no signal) forces review without --review", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    // No boundaryCandidates → confidence "low" → review is forced.
    const deps = baseDeps(cwd);
    let confirmCalled = false;
    deps.confirmReview = () => {
      confirmCalled = true;
      return Promise.resolve(true);
    };

    // --force bypasses the clean-session gates so the no-signal fallback boundary is
    // still produced; the point of this test is that low confidence forces review.
    const { restore } = captureStdout();
    const code = await run(["--input", originalPath, "--heuristics-only", "--force"], deps);
    restore();

    expect(code).toBe(0);
    expect(confirmCalled).toBe(true);
    expect(deps.lines.join("\n")).toContain("review: confirm before writing");

    await cleanIn();
    await cleanCwd();
  });

  it("medium confidence requires review without --review", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, { boundaryCandidates: MEDIUM_CANDIDATES });
    let confirmCalled = false;
    deps.confirmReview = () => {
      confirmCalled = true;
      return Promise.resolve(true);
    };
    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only"], deps)).toBe(0);
    restore();
    expect(confirmCalled).toBe(true);
    await cleanIn();
    await cleanCwd();
  });

  it("requires review even for a high-confidence decision", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("clean-trivial-removal.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const deps = baseDeps(cwd, {
      boundaryCandidates: [
        {
          idealIndex: 40,
          confidence: "high",
          summary: "corroborated onset",
          evidence: ["user correction", "failed test"],
          strength: 1,
          support: 2,
          distinctSignalClasses: 2,
        },
      ],
    });
    let confirmCalled = false;
    deps.confirmReview = async () => {
      confirmCalled = true;
      return true;
    };
    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only", "--force"], deps)).toBe(0);
    restore();
    expect(confirmCalled).toBe(true);
    await cleanIn();
    await cleanCwd();
  });

  it("publishes the selected boundary and reviewed claims while retaining audit observations", async () => {
    const { originalPath, cleanup: cleanIn } = await stageInput("user-correction.jsonl");
    const { cwd, cleanup: cleanCwd } = await tempCwd();
    const dropped = "rewrite the entire module";
    const before = "change public names";
    const after = "avoid changing public names";
    const deps = baseDeps(cwd, {
      boundaryCandidates: MEDIUM_CANDIDATES,
      failedHypotheses: [
        { text: dropped, recordIndex: 1 },
        { text: dropped, recordIndex: 2 },
        { text: before, recordIndex: 1 },
      ],
      negativeConstraints: [dropped],
      verifiedFacts: [{ text: "the module has a public entry point", recordIndex: 0 }],
    });
    deps.reviewWash = async (decision, tail, completeReview) => {
      const [duplicate, edited] = tail.claims;
      expect(duplicate.evidence.map(({ recordIndex }) => recordIndex)).toEqual([1, 2]);
      expect(tail.syntheticUserMessage.split(dropped)).toHaveLength(2);
      completeReview({
        boundaryId: decision.alternatives.find((item) => item.boundary_id === "conservative")
          ?.boundary_id,
        claimEdits: [
          { claimId: duplicate.id, text: null },
          { claimId: edited.id, text: after },
        ],
      });
      return true;
    };

    const { restore } = captureStdout();
    expect(await run(["--input", originalPath, "--heuristics-only"], deps)).toBe(0);
    restore();
    const washes = join(cwd, ".claude", "washes");
    const manifestName = (await readdir(washes)).find((entry) => entry.endsWith("-wash.json"))!;
    const manifest = JSON.parse(await readFile(join(washes, manifestName), "utf8"));
    expect(manifest.boundary.selected_boundary_id).toBe("conservative");
    const body = manifest.replacement_tail.synthetic_user_message;
    expect(body.match(/^- .+$/gm)).toEqual([`- ${after}`, "- the module has a public entry point"]);
    expect(body).not.toContain(dropped);
    const clone = await readFile(manifest.whitewashed_session.path, "utf8");
    expect(JSON.parse(clone.trimEnd().split("\n").at(-1)!).message.content).toBe(body);
    const [edited, untouched] = manifest.evidence_backed_claims;
    expect(manifest.evidence_backed_claims).toHaveLength(2);
    expect(manifest.replacement_tail.claim_ids).toEqual([edited.id, untouched.id]);
    expect(edited).toMatchObject({ text: after, origin: "reviewer", evidence: [] });
    expect(untouched).toMatchObject({
      origin: "transcript",
      evidence: [{ record_index: 0, source_record_sha256: expect.any(String) }],
    });
    const auditPaths = manifest.failed_paths_to_avoid.map((item: { path: string }) => item.path);
    expect(auditPaths).toEqual([dropped, dropped, before]);
    const md = await readFile(join(washes, manifestName.replace(/\.json$/, ".md")), "utf8");
    const active = md.split("## Evidence-backed active claims")[1].split("## Failed paths")[0];
    expect(active).toContain(`[reviewer] ${after}`);
    expect(active).toContain("[transcript] the module has a public entry point");
    expect(active).not.toContain(dropped);

    await cleanIn();
    await cleanCwd();
  });
  const invalidReviews = [
    [/review approved without finalizing the boundary and replacement tail/, undefined],
    [/reviewed replacement tail exceeds token cap/, "Keep this module intact. ".repeat(40)],
    [/review edit .* is empty or unsafe/, "the previous assistant used this path"],
    [/review leaves duplicate wording across claims or open questions/, "replace the module"],
  ] as const;
  it.each(invalidReviews)(
    "rejects an invalid review with diagnostic %s",
    async (diagnostic, text) => {
      const { dir, originalPath, cleanup } = await stageInput("user-correction.jsonl");
      const project = join(dir, "project");
      const privateTmp = join(dir, "temp");
      await mkdir(privateTmp);
      vi.stubEnv("TMPDIR", privateTmp);
      vi.stubEnv("TMP", privateTmp);
      vi.stubEnv("TEMP", privateTmp);
      const snapshots = async () =>
        (await readdir(privateTmp)).filter((name) => name.startsWith("wash-snap-"));
      const { lines: stdout, restore } = captureStdout();
      try {
        const deps = baseDeps(project, {
          failedHypotheses: [
            { text: "rewrite the module", recordIndex: 1 },
            { text: "replace the module", recordIndex: 1 },
          ],
        });
        deps.reviewWash = async (_decision, tail, completeReview) => {
          expect(await snapshots()).toHaveLength(1);
          if (text !== undefined)
            completeReview({ claimEdits: [{ claimId: tail.claims[0].id, text }] });
          return true;
        };
        const args = ["--input", originalPath, "--force", "--token-cap", "200"];
        expect(await run(args, deps)).toBe(3);
        expect(deps.lines.join("\n")).toMatch(diagnostic);
        expect(deps.lines.join("\n")).not.toContain("reviewed replacement tail (");
        expect(stdout.join("")).toBe("");
        expect(await readdir(project)).toEqual(["sess.jsonl"]);
        expect(await snapshots()).toEqual([]);
      } finally {
        restore();
        vi.unstubAllEnvs();
        await cleanup();
      }
    },
  );
});

// Exercise the historical pipeline directly as a regression fixture. Neither
// this driver nor the legacy index is shipped; installed CLI coverage is in skill-smoke.
describe("legacy review fixture over subprocess stdin", () => {
  let build: Awaited<ReturnType<typeof tempCwd>>;

  beforeAll(async () => {
    build = await tempCwd();
    const repo = fileURLToPath(new URL("../../", import.meta.url));
    await copyFile(join(repo, "package.json"), join(build.cwd, "package.json"));
    execFileSync(
      process.execPath,
      [
        join(repo, "node_modules", "typescript", "bin", "tsc"),
        "-p",
        "tsconfig.build.json",
        "--outDir",
        join(build.cwd, "dist"),
      ],
      { cwd: repo, timeout: 20_000 },
    );
  }, 25_000);

  afterAll(async () => {
    await build?.cleanup();
  });

  it.each([
    "before review",
    "opening prompt",
    "between prompts",
    "final prompt",
    "blank final",
    "approved edit",
  ])(
    "handles subprocess input through %s and disposes the snapshot",
    async (stopAt) => {
      const { originalPath, dir, cleanup } = await stageInput("user-correction.jsonl");
      try {
        const cwd = join(dir, "project");
        const privateTmp = join(dir, "temp");
        const home = join(dir, "home");
        await mkdir(privateTmp);
        await mkdir(home);
        const original = await readFile(originalPath);
        const child = spawn(
          process.execPath,
          [
            "--input-type=module",
            "--eval",
            `import { run } from ${JSON.stringify(pathToFileURL(join(build.cwd, "dist", "cli", "index.js")).href)}; process.exitCode = await run(process.argv.slice(1));`,
            "--",
            "--input",
            originalPath,
            "--project-root",
            cwd,
            "--heuristics-only",
            "--force",
          ],
          {
            cwd,
            env: {
              ...process.env,
              HOME: home,
              USERPROFILE: home,
              TMPDIR: privateTmp,
              TMP: privateTmp,
              TEMP: privateTmp,
            },
            stdio: ["pipe", "pipe", "pipe"],
            timeout: 5_000,
          },
        );
        let stdout = "";
        let stderr = "";
        let pending = "";
        const approve = stopAt === "approved edit";
        const secret = "review-example-only";
        const publishPrompt = "Publish this reviewed wash? [y/N] ";
        let previewAtPrompt: string | undefined;
        let boundaryId: string | undefined;
        let edited = false;
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
          if (child.stdin.writableEnded) return;
          pending += chunk.toString();
          const boundaryPrompt = /Boundary \[([^\n]+)\] \(default\): $/.exec(pending);
          if (boundaryPrompt) {
            pending = "";
            if (stopAt === "opening prompt") child.stdin.end();
            else if (stopAt === "between prompts") child.stdin.end("\n");
            else {
              if (approve) boundaryId = boundaryPrompt[1].split("/").find((id) => id !== "default");
              child.stdin.write(`${boundaryId ?? ""}\n`);
            }
          } else if (/Claim [^\n]+ \[keep\/drop\/edit\] \(keep\): $/.test(pending)) {
            pending = "";
            child.stdin.write(approve && !edited ? "edit\n" : "\n");
          } else if (pending.endsWith("Replacement constraint: ")) {
            pending = "";
            edited = true;
            child.stdin.write(`Keep the example credential token=${secret}\n`);
          } else if (pending.endsWith(publishPrompt)) {
            previewAtPrompt = stderr.slice(0, -publishPrompt.length);
            child.stdin.end(approve ? "yes\n" : stopAt === "blank final" ? "\n" : "");
          }
        });
        const exit = new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.stdin.once("error", reject);
          child.once("close", resolve);
        });
        if (stopAt === "before review") child.stdin.end();

        expect(await exit, stderr).toBe(approve ? 0 : 3);
        expect((await readdir(privateTmp)).filter((name) => name.startsWith("wash-snap-"))).toEqual(
          [],
        );
        expect(await readdir(home)).toEqual([]);
        expect(await readFile(originalPath)).toEqual(original);
        if (approve) {
          expect(boundaryId).toBeDefined();
          expect(edited).toBe(true);
          const preview =
            /reviewed boundary \[([^\n]+)\]: preserve_through=(\d+) remove_from=(\d+)\nreviewed replacement tail \((?:open|closed)\):\n([\s\S]+)\n$/.exec(
              previewAtPrompt ?? "",
            );
          expect(preview).not.toBeNull();
          const washes = join(cwd, ".claude", "washes");
          const name = (await readdir(washes)).find((entry) => entry.endsWith("-wash.json"))!;
          const manifest = JSON.parse(await readFile(join(washes, name), "utf8"));
          const body = preview![4];
          expect(preview!.slice(1, 4)).toEqual([
            boundaryId,
            String(manifest.boundary.preserve_through.message_index),
            String(manifest.boundary.remove_from.message_index),
          ]);
          expect(manifest.boundary.selected_boundary_id).toBe(boundaryId);
          expect(preview![2]).not.toBe(
            /selected boundary: preserve_through=(\d+)/.exec(stderr)?.[1],
          );
          expect(body).toContain("Keep the example credential [redacted]");
          expect(stderr).not.toContain(secret);
          expect(body).toBe(manifest.replacement_tail.synthetic_user_message);
          const clone = await readFile(manifest.whitewashed_session.path, "utf8");
          const records = clone.trimEnd().split("\n");
          expect(records).toHaveLength(Number(preview![3]) + 1);
          expect(JSON.parse(records.at(-1)!).message.content).toBe(body);
        } else {
          expect(stderr).toContain("review declined");
          if (stopAt !== "before review") expect(stderr).toContain("Boundary [");
          expect(previewAtPrompt !== undefined).toBe(
            stopAt === "final prompt" || stopAt === "blank final",
          );
          expect(stdout).toBe("");
          expect(await readdir(cwd)).toEqual(["sess.jsonl"]);
        }
      } finally {
        await cleanup();
      }
    },
    10_000,
  );
});
