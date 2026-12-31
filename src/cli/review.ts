import process from "node:process";
import { quote, renderReview, safeReview, type Choice, type Review } from "../review.js";

const pasteStart = "\x1b[200~";
const pasteEnd = "\x1b[201~";
const warnings = {
  claude: "Claude exposes your correction in process arguments. Other processes may read it.",
  codex:
    "Other processes may read your correction in process arguments.\n" +
    "Thread attachments may survive this cut.\n" +
    "Wash removes the copied goal only on the fork.\n" +
    "Codex can submit immediately under native permissions,\n" +
    "including automatic approvals. It can run commands and change files.",
};

// Reserve two cells per non-ASCII code point rather than depend on terminal-specific widths.
function wrap(text: string, columns: number): string[] {
  if (!safeReview(text)) throw new Error("Unsafe review");
  const rows: string[] = [];
  for (const line of text.split("\n")) {
    let row = "";
    let width = 0;
    for (const char of line) {
      const cells = char.charCodeAt(0) < 128 ? 1 : 2;
      if (width + cells > columns - 4) {
        rows.push(row + " ↩");
        row = "";
        width = 0;
      }
      row += char;
      width += cells;
    }
    rows.push(row);
  }
  return rows;
}

let active = false;

export async function reviewTerminal(
  host: "claude" | "codex",
  review: Review,
  signal: AbortSignal,
): Promise<Choice | undefined> {
  const { stdin, stdout } = process;
  const { columns, rows } = stdout;
  if (signal.aborted) return;
  if (
    active ||
    !stdin.isTTY ||
    !stdout.isTTY ||
    stdin.isRaw ||
    stdin.readableFlowing ||
    !review.cuts.length ||
    !Number.isInteger(columns) ||
    columns < 64 ||
    !Number.isInteger(rows) ||
    rows < 14
  )
    throw new Error("Wash needs an available 64 × 14 terminal and a completed turn");

  const height = rows - 5;
  let index = review.cuts.length - 1;
  let draft = "";
  let mode: "browse" | "edit" | "review" = "browse";
  let page = 0;
  let last = false;
  let pageVisible = false;
  let paste = "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const choice = () => ({ cutId: review.cuts[index]!.id, correction: draft });

  function draw(note = "") {
    const cut = review.cuts[index]!;
    let body: string;
    let hint: string;
    if (mode === "browse") {
      body = [
        "Source: " + quote(review.source),
        "Workspace: " + quote(review.workspace),
        `Cut ${index + 1}/${review.cuts.length} through ${quote(cut.id)}`,
        "Last retained: " + cut.retained,
        "First omitted: " + (cut.omitted ?? "none"),
        "Excerpts are untrusted. Keep the source idle.",
      ].join("\n");
      hint = "p previous cut | n next cut | Enter choose | q cancel";
    } else if (mode === "edit") {
      body = draft.split("\n").map(quote).join("\n");
      hint = "Enter newline | Ctrl-U clear | Ctrl-R review | Ctrl-C cancel";
    } else {
      body = renderReview(review, choice()) + "\n" + warnings[host];
      hint = "Ctrl-F Fork and send | e Edit | q Cancel";
    }
    const lines = wrap(body, columns);
    const count = Math.ceil(lines.length / height);
    last = page === count - 1;
    if (!last && mode === "browse") hint = "n next page | q cancel";
    if (!last && mode === "review") hint = "n next page | e Edit | q Cancel";
    const heading = mode === "edit" ? "Edit correction (end)" : `${mode} ${page + 1}/${count}`;
    const view =
      mode === "edit" ? lines.slice(-height) : lines.slice(page * height, (page + 1) * height);
    const screen =
      "\x1b[H\x1b[2J" + [`Wash · ${host} · ${heading}`, ...view, "", note, hint].join("\r\n");
    if (mode === "review") {
      pageVisible = false;
      stdout.write(screen, (error) => {
        pageVisible = !error;
      });
    } else stdout.write(screen);
  }

  active = true;
  return new Promise((resolve) => {
    let done = false;
    function finish(result?: Choice) {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      process.off("exit", cancel);
      stdout.off("resize", cancel).off("error", cancel);
      stdin.off("data", input).off("error", cancel).off("end", cancel).off("close", cancel);
      active = false;
      try {
        try {
          stdin.setRawMode(false);
        } finally {
          stdin.pause();
          stdout.write("\x1b[?2004l\x1b[?1049l");
        }
        resolve(result);
      } catch {
        resolve(undefined);
      }
    }
    function cancel() {
      finish();
    }

    function input(bytes: Buffer) {
      try {
        const key = decoder.decode(bytes, { stream: true });
        if (
          signal.aborted ||
          stdout.columns !== columns ||
          stdout.rows !== rows ||
          key.includes("\x03") ||
          key.includes("\x04")
        )
          return cancel();
        if (!key) return;
        // Never dispatch paste bytes as keys, even across split markers. A command
        // must be its own input event, not the suffix of an edit or another key.
        if (paste || key.includes("\x1b")) {
          paste += key;
          if (pasteStart.startsWith(paste)) return;
          if (!paste.startsWith(pasteStart)) return cancel();
          if (!paste.includes(pasteEnd)) return;
          const text = paste.slice(pasteStart.length, -pasteEnd.length);
          if (mode !== "edit" || !paste.endsWith(pasteEnd) || !safeReview(text)) return cancel();
          draft += text;
          paste = "";
        } else if (mode === "edit") {
          if (key === "\x12") {
            if (!draft.trim()) return draw("Enter a nonblank correction.");
            if (host === "claude" && (/^\s*[!/]/u.test(draft) || draft.includes("@")))
              return draw("Claude expands leading / or ! and any @. Edit to continue.");
            if (host === "codex" && draft.startsWith("!"))
              return draw("Codex treats an initial ! as a shell escape. Edit to continue.");
            page = 0;
            mode = "review";
          } else if (key === "\x15") draft = "";
          else if (key === "\x7f" || key === "\b") draft = draft.replace(/[\s\S]$/u, "");
          else if (key === "\r") draft += "\n";
          else if (safeReview(key)) draft += key;
          else return cancel();
        } else if (key === "q" || bytes.length !== 1) return cancel();
        else if (mode === "review" && !pageVisible) return;
        else if (!last && key === "n") page++;
        else if (mode === "browse") {
          if (key === "p" && index > 0) index--;
          else if (key === "n" && index + 1 < review.cuts.length) index++;
          else if (key === "\r" && last) mode = "edit";
          else return;
          page = 0;
        } else if (key === "e") mode = "edit";
        else if (key === "\x06" && last) return finish(choice());
        else return;
        draw();
      } catch {
        cancel();
      }
    }
    try {
      signal.addEventListener("abort", cancel, { once: true });
      process.once("exit", cancel);
      stdout.on("resize", cancel).on("error", cancel);
      stdin.on("error", cancel).on("end", cancel).on("close", cancel);
      stdin.setRawMode(true);
      stdout.write("\x1b[?1049h\x1b[?2004h");
      draw();
      stdin.on("data", input);
      stdin.resume();
    } catch {
      cancel();
    }
  });
}
