import { legalCuts, prefixAt, textOf } from "./native-context.js";
import { snapshotSession, type ActiveSession, type PiEntry, type PiMessage } from "./session.js";

interface Viewport {
  columns: number;
  rows: number;
}
interface DialogOptions {
  signal: AbortSignal;
  viewport: Viewport;
  current?(): boolean;
}
interface ReviewUI {
  visibleWidth(text: string): number;
  select(
    body: string | readonly string[],
    choices: string[],
    options: DialogOptions,
  ): Promise<string | undefined>;
  editor(body: string, prefill: string, options: DialogOptions): Promise<string | undefined>;
  showCorrection(rows: ReturnType<typeof layoutRows>, options: DialogOptions): Promise<void>;
  notify(text: string, kind?: "info" | "warning" | "error"): void;
}
export interface PiCommand {
  mode: string;
  hasUI: boolean;
  cwd: string;
  sessionManager: ActiveSession;
  isIdle(): boolean;
  ui: ReviewUI;
}

const controls = /(?:(?!\n)\p{Cc}|[\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFD])/u;
const cancel = "Cancel Wash";
const next = "Acknowledge this page";
const edit = "Edit full correction";
const manualCopy = "Show handoff for manual copy";
const copyFreshnessIntervalMs = 500;
const maxHandoffBytes = 16384;
const maxBodyRows = 240;
const rowBudget = new Error("Wash handoff exceeds its display row limit");
const unsafeLayout = new Error("Wash cannot safely display the exact plan");
const graphemes = new Intl.Segmenter();

export function safeReview(text: string): boolean {
  // LF is intentionally absent from the rejected ranges.
  return !controls.test(text);
}

/** Each row maps to a UTF-16 range in the input, excluding newlines and display marks. */
export function layoutRows(
  text: string,
  width: number,
  visibleWidth: ReviewUI["visibleWidth"],
  continuation = "",
  rowLimit?: number,
): { text: string; start: number; end: number; softWrap: boolean }[] {
  if (!safeReview(text)) throw unsafeLayout;
  const continuationWidth = visibleWidth(continuation);
  if (!Number.isSafeInteger(width) || width <= continuationWidth) throw unsafeLayout;
  let offset = 0;
  const rows: { text: string; start: number; end: number; softWrap: boolean }[] = [];
  for (const line of text.split("\n", rowLimit === undefined ? undefined : rowLimit + 1)) {
    const base = offset;
    offset += line.length + 1;
    let remaining = visibleWidth(line);
    let start = 0;
    let cells = 0;
    for (const { segment, index } of graphemes.segment(line)) {
      const size = visibleWidth(segment);
      if (!Number.isSafeInteger(size) || size <= 0 || size > width) throw unsafeLayout;
      if (remaining > width && cells + size > width - continuationWidth) {
        if (index === start) throw unsafeLayout;
        if (rowLimit !== undefined && rows.length >= rowLimit) throw rowBudget;
        const display = line.slice(start, index) + continuation;
        if (visibleWidth(display) > width) throw unsafeLayout;
        rows.push({
          text: display,
          start: base + start,
          end: base + index,
          softWrap: true,
        });
        remaining = visibleWidth(line.slice(index));
        start = index;
        cells = 0;
        if (remaining > width && size > width - continuationWidth) throw unsafeLayout;
      }
      cells += size;
    }
    if (rowLimit !== undefined && rows.length >= rowLimit) throw rowBudget;
    const display = line.slice(start);
    if (visibleWidth(display) > width) throw unsafeLayout;
    rows.push({
      text: display,
      start: base + start,
      end: base + line.length,
      softWrap: false,
    });
  }
  return rows;
}

export function reviewHeight({ columns, rows }: Viewport): number {
  if (!Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) || columns < 64 || rows < 22)
    throw new Error("Expand the terminal to at least 64 columns and 22 rows to review Wash");
  // Reserve rows for Pi's chrome, the page heading and dialog controls.
  return Math.min(rows - 12, 16);
}

export function previewPages(
  text: string,
  viewport: Viewport,
  visibleWidth: ReviewUI["visibleWidth"],
): string[][] {
  const height = reviewHeight(viewport);
  const rows = layoutRows(text, viewport.columns, visibleWidth, " ↩", maxBodyRows);
  const pages: string[][] = [];
  for (let i = 0; i < rows.length; i += height)
    pages.push(rows.slice(i, i + height).map((row) => row.text));
  return pages;
}

interface Host {
  inMemory: Parameters<typeof snapshotSession>[2];
  version: string;
  terminal(): Viewport;
  supported(): boolean;
}

function textMessage(message: PiMessage): string | undefined {
  const { role, content } = message;
  const bookkeeping =
    role === "user"
      ? []
      : [
          "api",
          "provider",
          "model",
          "responseModel",
          "responseId",
          "providerThinkingLevel",
          "thinkingLevel",
          "diagnostics",
          "usage",
          "stopReason",
          "rawStopReason",
          "endTurn",
          "durationMs",
        ];
  if (
    (role !== "user" && (role !== "assistant" || message.stopReason !== "stop")) ||
    Object.keys(message).some(
      (key) => !["role", "content", "timestamp", ...bookkeeping].includes(key),
    )
  )
    return;
  if (role === "user" && typeof content === "string") return content;
  if (!Array.isArray(content) || content.length !== 1) return;
  const [block] = content;
  if (
    block &&
    Object.keys(block).length === 2 &&
    Object.hasOwn(block, "type") &&
    Object.hasOwn(block, "text") &&
    block.type === "text" &&
    typeof block.text === "string"
  )
    return block.text;
  return undefined;
}

function quote(line: string): string {
  return JSON.stringify(line).replaceAll("@", "\\u0040");
}

function snippet(entry: PiEntry | undefined): string {
  if (!entry) return "none";
  const label = entry.message?.role ?? entry.type;
  const text = textOf(
    entry.message?.content ?? entry.message?.summary ?? Reflect.get(entry, "summary"),
  );
  const excerpt = [...text.slice(0, 130)].slice(0, 60).join("");
  if (!safeReview(label) || !safeReview(excerpt)) return "[unsafe snippet not displayed]";
  return `${label}${excerpt ? ` ${quote(excerpt)}${excerpt.length < text.length ? "…" : ""}` : " (no text)"}`;
}

export async function runPiWash(
  args: string,
  ctx: PiCommand,
  host: Host,
  signal: AbortSignal,
): Promise<void> {
  const { ui } = ctx;
  if (ctx.mode !== "tui" || !ctx.hasUI || !ctx.isIdle()) {
    ui.notify("Wash needs an idle interactive Pi session", "warning");
    return;
  }
  const arg = args.trim();
  const entry = /^--entry ([a-zA-Z0-9][a-zA-Z0-9._-]{0,191})$/.exec(arg)?.[1];
  if (arg && !entry) {
    ui.notify("Usage: /wash [--entry ID]", "warning");
    return;
  }
  const staleReview = () =>
    ui.notify("Wash review is stale or unverifiable. Run /wash again.", "warning");
  const size = { ...host.terminal() };
  const manager = ctx.sessionManager;
  const cwd = ctx.cwd;
  const checkDisplay = () => {
    signal.throwIfAborted();
    const current = host.terminal();
    if (current.columns !== size.columns || current.rows !== size.rows)
      throw new Error("Wash terminal changed; run /wash again to review the exact plan");
  };
  if (!host.supported()) return staleReview();
  reviewHeight(size);
  const dialog = { signal, viewport: size };
  const select = async (
    body: string | readonly string[],
    choices: string[],
    current?: () => boolean,
  ) => {
    const selected = await ui.select(body, choices, { ...dialog, current });
    if (!current) checkDisplay();
    return selected !== undefined && choices.includes(selected) ? selected : undefined;
  };
  const file = manager.getSessionFile();
  const snapshot = await snapshotSession(manager, cwd, host.inMemory);
  if ([snapshot.dir, snapshot.workspace].some((path) => !safeReview(path) || path.includes("\n")))
    throw new Error("Wash cannot safely display the session directory or workspace");
  const branch = snapshot.source.getBranch(snapshot.leaf);
  const cuts = legalCuts(branch);
  if (!cuts.length) throw new Error("No legal Pi cut on the active branch");
  let cursor = entry ? cuts.findIndex(({ id }) => id === entry) : cuts.length - 1;
  if (cursor < 0) throw new Error("Pi cut is not a legal active-branch entry");
  const turnCount = [0];
  for (const item of branch)
    turnCount.push(turnCount.at(-1)! + Number(item.message?.role === "user"));
  // A Git invocation is not an OS-enforced read-only boundary. Do not probe.
  const status = "Git status unknown.";
  const advisory = `${status}\nWorkspace advisory only. Wash makes no rollback or attribution claims and does not change workspace files.`;
  const current = () => {
    try {
      checkDisplay();
      return (
        host.supported() &&
        ctx.isIdle() &&
        ctx.sessionManager === manager &&
        ctx.cwd === cwd &&
        manager.getSessionFile() === file &&
        manager.getLeafId() === snapshot.leaf
      );
    } catch {
      return false;
    }
  };
  const assertFresh = async () => {
    const start = performance.now();
    try {
      if (!current()) return;
      await snapshot.assertFresh(manager, cwd);
      if (current() && performance.now() < start + 2000) return start;
    } catch {
      // Native diagnostics may contain source data.
    }
    return undefined;
  };
  let draft = "";
  for (;;) {
    if (!current()) return staleReview();
    const cut = cuts[cursor]!;
    const retained = cut.index + 1;
    const omitted = branch.length - retained;
    let earlierTurn = cursor - 1;
    while (earlierTurn >= 0 && turnCount[cuts[earlierTurn]!.index + 1] === turnCount[retained])
      earlierTurn--;
    let laterTurn = cursor + 1;
    while (laterTurn < cuts.length && turnCount[cuts[laterTurn]!.index + 1] === turnCount[retained])
      laterTurn++;
    const compaction = branch.slice(0, retained).some(({ type }) => type === "compaction");
    let prefix;
    try {
      prefix = prefixAt(snapshot, { legalCuts: [cut] }, cut.id);
    } catch {
      // A raw closure can still be split by native compaction or context edits.
    }
    const message = prefix?.context.messages.at(-1);
    const choose = "Use this cut";
    const choice = await select(
      [
        `Wash legal cut ${cursor + 1}/${cuts.length} · user turn ${turnCount[retained]}/${turnCount.at(-1)}`,
        `Entry ${cut.id}: ${retained} retained, ${omitted} omitted (${turnCount.at(-1)! - turnCount[retained]!} user turn starts).`,
        `Last retained (effective): ${message ? snippet({ ...branch[cut.index]!, message }) : snippet(branch[cut.index])}`,
        `First omitted (saved): ${snippet(branch[retained])}`,
        prefix
          ? "Retained tool pairs closed."
          : "Unsafe effective prefix; this cut cannot be selected.",
        ...(compaction ? ["Retained compaction can carry forward earlier reasoning."] : []),
      ].join("\n"),
      [
        cancel,
        ...(prefix ? [choose] : []),
        ...(cursor > 0 ? ["Previous cut"] : []),
        ...(cursor + 1 < cuts.length ? ["Next cut"] : []),
        ...(earlierTurn >= 0 ? ["Previous turn"] : []),
        ...(laterTurn < cuts.length ? ["Next turn"] : []),
      ],
    );
    if (choice === "Previous cut") {
      cursor--;
      continue;
    }
    if (choice === "Next cut") {
      cursor++;
      continue;
    }
    if (choice === "Previous turn") {
      cursor = earlierTurn;
      continue;
    }
    if (choice === "Next turn") {
      cursor = laterTurn;
      continue;
    }
    if (choice !== choose || !prefix) return;
    const unsupported = "Wash cannot copy unsupported or divergent retained Pi history.";
    const budget = "Wash handoff exceeds its message, byte or display row limits.";
    const unsafe = "Wash cannot safely display the exact handoff.";
    const effective = prefix.context.messages;
    if (!effective.length) return ui.notify(unsupported, "warning");
    if (effective.length > 64) return ui.notify(budget, "warning");
    const history = ["@@WASH RETAINED PI HISTORY (quoted data)"];
    let count = 0;
    let bytes = history[0]!.length + 1;
    for (let i = 0; i < retained; i++) {
      const item = branch[i]!;
      if (item.type !== "message") {
        const fields =
          item.type === "model_change"
            ? ["provider", "modelId"]
            : item.type === "thinking_level_change"
              ? ["thinkingLevel"]
              : [];
        if (
          !fields.length ||
          fields.some((key) => typeof Reflect.get(item, key) !== "string") ||
          Object.keys(item).some(
            (key) => !["type", "id", "parentId", "timestamp", ...fields].includes(key),
          )
        )
          return ui.notify(unsupported, "warning");
        continue;
      }
      if (
        Object.keys(item).some(
          (key) => !["type", "id", "parentId", "timestamp", "message"].includes(key),
        )
      )
        return ui.notify(unsupported, "warning");
      const message = effective[count++];
      const text = message && textMessage(message);
      if (
        !message ||
        text === undefined ||
        !item.message ||
        item.message.role !== message.role ||
        textMessage(item.message) !== text
      )
        return ui.notify(unsupported, "warning");
      if (text.length > maxHandoffBytes || Buffer.byteLength(text) > maxHandoffBytes)
        return ui.notify(budget, "warning");
      if (!safeReview(text)) return ui.notify(unsafe, "warning");
      const role = `@@WASH ROLE ${message.role}`;
      history.push(role);
      bytes += role.length + 1;
      for (const line of text.split("\n", maxBodyRows + 1)) {
        const first = graphemes.segment(line).containing(0);
        if (first && ui.visibleWidth(first.segment) <= 0) return ui.notify(unsafe, "warning");
        const quoted = quote(line);
        bytes += Buffer.byteLength(quoted) + 1;
        if (bytes > maxHandoffBytes || history.length >= maxBodyRows)
          return ui.notify(budget, "warning");
        history.push(quoted);
      }
    }
    if (count !== effective.length) return ui.notify(unsupported, "warning");
    const correction = "@@WASH OPERATOR CORRECTION (verbatim)";
    history.push(correction);
    bytes += correction.length + 1;
    if (bytes >= maxHandoffBytes) return ui.notify(budget, "warning");
    if ((await select(`Wash workspace review\n${advisory}`, [cancel, edit])) !== edit) return;
    if (!current()) return staleReview();
    for (;;) {
      if (!current()) return staleReview();
      const message = await ui.editor(
        "Wash: write the full corrective user message (no generated text)",
        draft,
        dialog,
      );
      checkDisplay();
      if (message === undefined) return;
      if (
        message.length > 8192 ||
        Buffer.byteLength(message) > 8192 ||
        message.split("\n", 121).length > 120
      )
        return ui.notify(budget, "warning");
      if (!safeReview(message) || message.includes("@@WASH")) return ui.notify(unsafe, "warning");
      if (!message.trim()) return ui.notify("Wash requires a nonempty correction", "warning");
      if (bytes + Buffer.byteLength(message) > maxHandoffBytes) return ui.notify(budget, "warning");
      draft = message;
      const review = [
        `@@WASH UI Source: ${snapshot.sourceId}`,
        `@@WASH UI Revision: ${snapshot.revision}`,
        `@@WASH UI Directory: ${quote(snapshot.dir)}`,
        `@@WASH UI Workspace: ${quote(snapshot.workspace)}`,
        `@@WASH UI Active leaf: ${snapshot.leaf}`,
        `@@WASH UI Last retained Pi entry: ${cut.id}`,
        `@@WASH UI Review profile: pi-${host.version}-macos-operator-tui`,
        "@@WASH UI Use only trusted text. Inspect every line.",
        "@@WASH UI Cancel if anything is sensitive; Wash cannot tell.",
        "@@WASH UI Pi and terminal copy, clipboard shortcuts, debug",
        "@@WASH UI screen dumps and recording can capture this text.",
        "@@WASH UI Wash only displays; it does not save, copy or send.",
        "@@WASH UI Preview only: correction is quoted here.",
        "@@WASH UI ↩ joins the next row; other rows end at LF or end.",
        ...history,
        ...message.split("\n").map(quote),
        "@@WASH UI End of proposed handoff.",
      ].join("\n");
      let pages: string[][];
      let rows: ReturnType<typeof layoutRows>;
      try {
        rows = layoutRows(
          `${history.join("\n")}\n${message}`,
          size.columns - 1,
          ui.visibleWidth,
          "",
          maxBodyRows,
        );
        pages = previewPages(review, size, ui.visibleWidth);
      } catch (error) {
        if (error === rowBudget) return ui.notify(budget, "warning");
        if (error === unsafeLayout) return ui.notify(unsafe, "warning");
        throw error;
      }
      if ((await assertFresh()) === undefined) return staleReview();
      const back = "Browse cuts again";
      let selected: string | undefined;
      for (const [i, page] of pages.entries()) {
        if (!current()) return staleReview();
        selected = await select(
          [`@@WASH UI Review ${i + 1}/${pages.length}`, ...page],
          [cancel, next, edit, back],
          current,
        );
        if (selected !== next) break;
      }
      if (selected === next) {
        if ((await assertFresh()) === undefined) return staleReview();
        selected = await select(
          [
            "@@WASH UI Review complete. Wash does not copy or send.",
            "@@WASH UI Normal copy and screen recording remain possible.",
          ],
          [cancel, manualCopy, edit, back],
          current,
        );
      }
      if (!current()) return staleReview();
      if (selected === edit) continue;
      if (selected === back) break;
      if (selected !== manualCopy) return;
      const start = await assertFresh();
      if (start === undefined) return staleReview();
      const stale = new AbortController();
      const copySignal = AbortSignal.any([signal, stale.signal]);
      let expires = start + 2000;
      let closed = false;
      let timer: ReturnType<typeof setTimeout>;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const copyCurrent = () => {
        if (closed || copySignal.aborted) return false;
        if (performance.now() < expires && current() && performance.now() < expires) return true;
        // A synchronous UI guard must not replace Pi's component mid-render.
        queueMicrotask(() => {
          if (!closed) stale.abort();
        });
        return false;
      };
      const armWatchdog = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(
          () => {
            if (copyCurrent()) armWatchdog();
          },
          Math.ceil(Math.max(0, expires - performance.now())),
        );
      };
      const checkCopySource = async () => {
        if (!copyCurrent()) return;
        const sample = await assertFresh();
        if (closed || copySignal.aborted) return;
        if (sample === undefined || !copyCurrent()) return stale.abort();
        expires = sample + 2000;
        armWatchdog();
        timer = setTimeout(checkCopySource, copyFreshnessIntervalMs);
      };
      if (!copyCurrent()) return staleReview();
      armWatchdog();
      timer = setTimeout(checkCopySource, copyFreshnessIntervalMs);
      try {
        await ui.showCorrection(rows, { ...dialog, signal: copySignal, current: copyCurrent });
      } finally {
        closed = true;
        clearTimeout(timer);
        clearTimeout(watchdog);
      }
      signal.throwIfAborted();
      if (stale.signal.aborted) staleReview();
      return;
    }
  }
}
