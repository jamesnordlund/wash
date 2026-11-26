import { randomBytes } from "node:crypto";
import type { NativeAuditPlan } from "../wash-audit/index.js";
import { legalCuts, prefixAt, textOf } from "./native-context.js";
import { snapshotSession, type ActiveSession, type OpenSession, type PiEntry } from "./session.js";

interface Viewport {
  columns: number;
  rows: number;
}
interface DialogOptions {
  signal: AbortSignal;
  viewport: Viewport;
}
interface ReviewUI {
  visibleWidth(text: string): number;
  select(
    body: string | readonly string[],
    choices: string[],
    options: DialogOptions,
  ): Promise<string | undefined>;
  editor(body: string, prefill: string, options: DialogOptions): Promise<string | undefined>;
  showCorrection(text: string, options: DialogOptions): Promise<void>;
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

const controls = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u;
const cancel = "Cancel Wash";
const approve = "Approve exact plan and publish";
const next = "Continue preview";
const edit = "Edit full correction";
const manualCopy = "Show correction for manual copy";
const copyFreshnessIntervalMs = 500;
const profile = "pi-1.6.0-macos-operator-tui";
const graphemes = new Intl.Segmenter();

export function safeReview(text: string): boolean {
  return !controls.test(text.replaceAll("\n", ""));
}

/** Each row maps to a UTF-16 range in the input, excluding newlines and display marks. */
export function layoutRows(
  text: string,
  width: number,
  visibleWidth: ReviewUI["visibleWidth"],
  continuation = "",
): { text: string; start: number; end: number; softWrap: boolean }[] {
  if (!safeReview(text)) throw new Error("Wash cannot safely display the exact plan");
  const continuationWidth = visibleWidth(continuation);
  if (!Number.isSafeInteger(width) || width <= continuationWidth)
    throw new Error("Expand the terminal to display the full Wash message");
  let offset = 0;
  return text.split("\n").flatMap((line) => {
    const base = offset;
    offset += line.length + 1;
    let remaining = visibleWidth(line);
    let start = 0;
    let cells = 0;
    const rows = [];
    if (remaining > width) {
      for (const { segment, index } of graphemes.segment(line)) {
        const size = visibleWidth(segment);
        if (cells + size <= width - continuationWidth) {
          cells += size;
          continue;
        }
        if (index === start)
          throw new Error("Expand the terminal to display the full Wash message");
        rows.push({
          text: line.slice(start, index) + continuation,
          start: base + start,
          end: base + index,
          softWrap: true,
        });
        remaining -= cells;
        start = index;
        if (remaining <= width) break;
        if (size > width - continuationWidth)
          throw new Error("Expand the terminal to display the full Wash message");
        cells = size;
      }
    }
    rows.push({
      text: line.slice(start),
      start: base + start,
      end: base + line.length,
      softWrap: false,
    });
    return rows;
  });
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
  const rows = layoutRows(text, viewport.columns, visibleWidth, " ↩");
  const pages: string[][] = [];
  for (let i = 0; i < rows.length; i += height)
    pages.push(rows.slice(i, i + height).map((row) => row.text));
  return pages;
}

interface Host {
  open: OpenSession;
  inMemory: Parameters<typeof snapshotSession>[2];
  agentDir: string;
  version: string;
  canPublish(ctx: PiCommand, revision: string): boolean;
  publicationHold?: string;
  loadPublication?(): Promise<typeof import("./publish.js")>;
  terminal(): Viewport;
}

function snippet(entry: PiEntry | undefined): string {
  if (!entry) return "none";
  const label = entry.message?.role ?? entry.type;
  const text = textOf(
    entry.message?.content ?? entry.message?.summary ?? Reflect.get(entry, "summary"),
  );
  const excerpt = [...text.slice(0, 130)].slice(0, 60).join("");
  if (!safeReview(label) || !safeReview(excerpt)) return "[unsafe snippet not displayed]";
  return `${label}${excerpt ? ` ${JSON.stringify(excerpt)}${excerpt.length < text.length ? "…" : ""}` : " (no text)"}`;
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
  const size = host.terminal();
  const checkDisplay = () => {
    signal.throwIfAborted();
    const current = host.terminal();
    if (current.columns !== size.columns || current.rows !== size.rows)
      throw new Error("Wash terminal changed; run /wash again to review the exact plan");
  };
  reviewHeight(size);
  const dialog = { signal, viewport: size };
  const select = async (body: string | readonly string[], choices: string[]) => {
    const selected = await ui.select(body, choices, dialog);
    checkDisplay();
    return selected;
  };
  const snapshot = await snapshotSession(ctx.sessionManager, ctx.cwd, host.inMemory);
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
  const canPublish = () =>
    !!host.loadPublication && !host.publicationHold && host.canPublish(ctx, snapshot.revision);
  let previewReason =
    snapshot.publicationRefusal ??
    host.publicationHold ??
    (canPublish() ? undefined : "this Pi launch is outside the operator publication profile");
  let publication: Awaited<ReturnType<NonNullable<Host["loadPublication"]>>> | undefined;
  if (!previewReason && host.loadPublication) {
    try {
      publication = await host.loadPublication();
      await publication.preflightPiStorage(snapshot.workspace, snapshot.dir, host.agentDir);
    } catch (error) {
      const detail =
        error instanceof Error && error.message.startsWith("Wash private storage:")
          ? error.message
          : "private storage could not be verified";
      previewReason = detail;
    }
  }
  const eligible = previewReason === undefined;
  if (previewReason) ui.notify(`Wash preview only: ${previewReason}`, "warning");
  const checkAuthority = () => {
    checkDisplay();
    if (ctx.sessionManager.getLeafId() !== snapshot.leaf)
      throw new Error("Pi source changed; run /wash again to review a fresh plan");
    if (!ctx.isIdle() || !canPublish())
      throw new Error("Wash operator profile changed; no approval can be used");
  };
  const assertFresh = async () => {
    const { sessionManager, cwd } = ctx;
    checkDisplay();
    if (!ctx.isIdle()) throw new Error("Pi session became busy; review a fresh plan");
    await snapshot.assertFresh(sessionManager, cwd);
    checkDisplay();
    if (
      !ctx.isIdle() ||
      ctx.sessionManager !== sessionManager ||
      ctx.cwd !== cwd ||
      sessionManager.getLeafId() !== snapshot.leaf
    )
      throw new Error("Pi source changed; run /wash again to review a fresh plan");
  };
  const assertCurrent = async () => {
    await assertFresh();
    checkAuthority();
  };
  let draft = "";
  for (;;) {
    checkDisplay();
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
    if ((await select(`Wash workspace review\n${advisory}`, [cancel, edit])) !== edit) return;
    for (;;) {
      checkDisplay();
      const message = await ui.editor(
        "Wash: write the full corrective user message (no generated text)",
        draft,
        dialog,
      );
      checkDisplay();
      if (message === undefined) return;
      if (!safeReview(message)) {
        ui.notify("Wash requires safe UTF-8 correction text", "warning");
        continue;
      }
      draft = message;
      if (Buffer.byteLength(draft, "utf8") > 8192 || draft.split("\n").length > 120) {
        ui.notify(
          "Wash correction exceeds 8192 bytes or 120 lines. Edit the draft to continue.",
          "warning",
        );
        continue;
      }
      if (!draft.trim()) {
        ui.notify("Wash requires a nonempty correction", "warning");
        continue;
      }
      const plan: NativeAuditPlan = Object.freeze({
        harness: "pi",
        harnessVersion: host.version,
        profile: eligible ? profile : "preview-only",
        sourceId: snapshot.sourceId,
        sourceRevision: snapshot.revision,
        workspace: snapshot.workspace,
        branchId: snapshot.leaf,
        cutKind: "entry",
        cutId: cut.id,
        message,
      });
      // A JSON string for each logical line preserves leading/trailing spaces and blank lines.
      const review = [
        `Source: ${plan.sourceId}`,
        `Revision: ${plan.sourceRevision}`,
        `Workspace: ${JSON.stringify(plan.workspace)}`,
        `Active leaf: ${plan.branchId}`,
        `Last retained Pi entry: ${plan.cutId}`,
        `Review profile: ${plan.profile}`,
        "User-authored correction (one JSON string per line, ↩ marks a soft wrap):",
        ...plan.message.split("\n").map((line) => JSON.stringify(line)),
        "End of correction.",
      ].join("\n");
      let pages: string[][];
      try {
        pages = previewPages(review, size, ui.visibleWidth);
      } catch {
        ui.notify(
          "Wash cannot fit the exact plan. Edit the draft or expand the terminal and run /wash again.",
          "warning",
        );
        continue;
      }
      await assertFresh();
      let revise = false;
      for (const [i, page] of pages.entries()) {
        checkDisplay();
        const selected = await select(
          [`Wash plan ${i + 1}/${pages.length}`, ...page],
          [cancel, next, edit],
        );
        if (selected === edit) {
          revise = true;
          break;
        }
        if (selected !== next) return;
      }
      if (revise) continue;
      await assertFresh();
      const mayApprove = eligible && canPublish();
      const back = "Browse cuts again";
      const selected = await select(
        mayApprove
          ? "Wash: approve the complete user-authored plan just reviewed?"
          : `Wash preview only: publication is unavailable.\n${previewReason ?? "The operator publication profile changed."}`,
        [cancel, mayApprove ? approve : manualCopy, edit, back],
      );
      if (selected === manualCopy && !mayApprove) {
        await assertFresh();
        const stale = new AbortController();
        const copySignal = AbortSignal.any([signal, stale.signal]);
        let closed = false;
        let timer: ReturnType<typeof setTimeout>;
        const checkCopySource = async () => {
          if (closed || copySignal.aborted) return;
          try {
            await assertFresh();
          } catch {
            if (!closed && !copySignal.aborted) stale.abort();
            return;
          }
          // Schedule from completion so only one bounded source read is in flight.
          if (!closed && !copySignal.aborted)
            timer = setTimeout(checkCopySource, copyFreshnessIntervalMs);
        };
        timer = setTimeout(checkCopySource, copyFreshnessIntervalMs);
        try {
          await ui.showCorrection(plan.message, { ...dialog, signal: copySignal });
        } finally {
          closed = true;
          clearTimeout(timer);
        }
        checkDisplay();
        if (stale.signal.aborted)
          ui.notify("Wash source changed. Run /wash to review again.", "warning");
        return;
      }
      if (selected === edit) continue;
      if (selected === back) break;
      if (!publication || !mayApprove || selected !== approve) return;
      checkAuthority();
      const { nativePlanSha256, finishPiWash } = publication;
      const planSha256 = nativePlanSha256(plan);
      let available = true;
      const id = await finishPiWash({
        snapshot,
        prefix,
        plan,
        open: host.open,
        agentDir: host.agentDir,
        assertCurrent,
        checkAuthority,
        consumeApproval(presented) {
          if (!available) return;
          available = false;
          if (presented !== plan || nativePlanSha256(presented) !== planSha256) return;
          return { planSha256, sha256: randomBytes(32).toString("hex") };
        },
        cleanupWarning: () =>
          ui.notify(
            "Wash private staging cleanup could not be confirmed; do not remove unknown files",
            "warning",
          ),
      });
      try {
        await assertCurrent();
        checkAuthority();
      } catch {
        ui.notify(
          "Verified clone and audit committed, but resume handoff was suppressed because the review is no longer current.",
          "warning",
        );
        return;
      }
      const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
      ui.notify(
        `Verified clone and audit committed. ${status} Recheck workspace before resuming.\nResume: cd ${quote(plan.workspace)} && pi --session-dir ${quote(snapshot.dir)} --session ${id}`,
        "info",
      );
      return;
    }
  }
}
