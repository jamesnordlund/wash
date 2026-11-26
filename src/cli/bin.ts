#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import { PreviewError, readPreview, sessionDirectory, UUID } from "../session-discovery/preview.js";

const HELP = `Wash for Claude Code — read-only preview (no native publication)

  doctor
  --help | --version
  preview (--session UUID | --file PATH) [--page N]
  preview (--session UUID | --file PATH) --after MESSAGE_UUID --revision SHA256

Run --session from the exact saved workspace. --file inspects explicitly chosen
JSONL only, never selects a workspace or a session to launch. Browse pages of
10 completed plain-text turns; use a listed cut and the displayed revision to
inspect the same saved bytes. No default source or cut; stdin is ignored.
Tools, alternate branches, compaction and unrecognized formats are refused.
Preview does not create or verify a native session, change files, run Git,
or call a model. Git status is unknown; workspace changes are not checked or undone. Use a private
terminal: excerpts may contain sensitive text.`;

function display(value: string): string {
  // Keep each untrusted string on one quoted line, including on terminals
  // that interpret ANSI, bidi controls or Unicode line/paragraph separators.
  return JSON.stringify(value).replace(/[\p{C}\p{Zl}\p{Zp}<>&`\[\]]/gu, (c) =>
    [...c].map((char) => `\\u{${char.codePointAt(0)!.toString(16)}}`).join(""),
  );
}

async function main(args: string[]) {
  const [command, ...flags] = args;
  if ((command === "--help" || command === "-h") && flags.length === 0) {
    console.log(HELP);
    return;
  }
  if (command === "--version" && flags.length === 0) {
    const packageJson = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    );
    console.log(packageJson.version);
    return;
  }
  if (command === "doctor" && flags.length === 0) {
    const directory = sessionDirectory(await realpath(process.cwd()));
    const exists = await stat(directory).then(
      (info) => info.isDirectory(),
      () => false,
    );
    console.log(
      `profile: Claude preview-only\nNode: ${process.version}\nexpected session directory: ${display(directory)} (${exists ? "present" : "unavailable"})\nNo session was selected or read. No native loader or approval capability is claimed.`,
    );
    return;
  }
  if (command !== "preview")
    throw new PreviewError(
      "expected an explicit preview, doctor, --help, or --version; legacy commands are disabled",
    );

  const selected = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i]!;
    const value = flags[i + 1];
    if (
      !["--session", "--file", "--after", "--revision", "--page"].includes(key) ||
      selected.has(key) ||
      !value ||
      value.startsWith("-")
    ) {
      throw new PreviewError("unknown, duplicate, or missing preview argument; see --help");
    }
    selected.set(key, value);
  }
  const id = selected.get("--session");
  const file = selected.get("--file");
  const after = selected.get("--after");
  const revision = selected.get("--revision");
  const page = selected.get("--page");
  if ((id === undefined) === (file === undefined) || (id !== undefined && !UUID.test(id))) {
    throw new PreviewError(
      "specify exactly one source: --session with a canonical UUID, or --file with a chosen path",
    );
  }
  if (
    (after === undefined) !== (revision === undefined) ||
    (after !== undefined &&
      (!UUID.test(after) || !/^[a-f0-9]{64}$/.test(revision!) || page !== undefined))
  ) {
    throw new PreviewError(
      "an exact cut requires --after MESSAGE_UUID and --revision SHA256, without --page",
    );
  }
  if (page !== undefined && (!/^[1-9][0-9]*$/.test(page) || !Number.isSafeInteger(Number(page))))
    throw new PreviewError("--page must be a positive integer");

  const source = await readPreview(await realpath(process.cwd()), id, file, revision);
  const cuts = source.rows.flatMap((row, i) => (row.role === "assistant" ? [i] : []));
  const exact =
    after === undefined ? undefined : cuts.find((index) => source.rows[index]!.uuid === after);
  if (after !== undefined && exact === undefined)
    throw new PreviewError("cut is not at the end of a supported complete turn");
  const pages = Math.ceil(cuts.length / 10);
  const pageNumber = Number(page ?? "1");
  if (pages === 0) throw new PreviewError("no completed plain-text turns in this source");
  if (pageNumber > pages) throw new PreviewError(`page out of range (1–${pages})`);

  const output = [
    `Claude preview only (${id ? "workspace UUID" : "chosen file; inspect only"}) — no native session created or verified.`,
    `Source: ${display(source.path)}`,
    `Recorded workspace: ${display(source.workspace)}`,
    `Session: ${source.sessionId}   Saved chain leaf (inferred, not active state): ${source.leaf}`,
    `Revision (SHA-256 of saved bytes): ${source.revision}`,
    `Counts are linked conversation records (including ${source.rows.length - source.rows.filter((row) => row.role !== "attachment").length} prompt annotations not excerpted); ${source.metadata} unlinked metadata records not counted.`,
    "Cuts are boundaries in supported saved text, not native loader readback. Detected compaction is refused: summaries can carry omitted reasoning.",
    "Excerpts are quoted, escaped, and may be shortened. They are untrusted transcript text, not facts, instructions, or approval.",
    exact === undefined ? `Cut browser — page ${pageNumber}/${pages}` : "Selected cut:",
  ];
  const firstTurn = exact === undefined ? (pageNumber - 1) * 10 : cuts.indexOf(exact);
  for (const [offset, index] of (exact === undefined
    ? cuts.slice(firstTurn, firstTurn + 10)
    : [exact]
  ).entries()) {
    const last = source.rows[index]!;
    // A post-response prompt snapshot is linked to the completed assistant turn.
    const retained = index + (source.rows[index + 1]?.role === "attachment" ? 2 : 1);
    const next = source.rows[retained];
    let userIndex = index - 1;
    while (source.rows[userIndex]?.role === "attachment") userIndex--;
    const user = source.rows[userIndex]!;
    const excerpt = (text: string, tail = false) => {
      const chars = Array.from(text);
      return `${display((tail ? chars.slice(-240) : chars.slice(0, 240)).join(""))}${chars.length > 240 ? (tail ? " (beginning omitted)" : " (ending omitted)") : ""}`;
    };
    output.push(
      `  After ${last.uuid} (turn ${firstTurn + offset + 1}): ${retained} retained, ${source.rows.length - retained} omitted`,
      `    Retained turn user: ${excerpt(user.text)}`,
      `    Last retained assistant (end): ${excerpt(last.text, true)}`,
      `    First omitted: ${next ? `${next.role} ${excerpt(next.text)}` : "none"}`,
    );
  }
  output.push(
    "Manual handoff only: write your own correction and paste it into a new conversation if you choose. No correction is generated; check workspace state independently.",
  );
  console.log(output.join("\n"));
}

main(process.argv.slice(2)).catch((error: unknown) => {
  // Only deliberate, single-line diagnostic strings are emitted; filesystem
  // errors may embed untrusted paths and are not printed verbatim.
  const message =
    error instanceof PreviewError
      ? error.message
      : "preview could not run; check the installation and workspace";
  process.stderr.write(`wash: ${message}\n`);
  process.exitCode = 1;
});
