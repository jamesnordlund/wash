import { rm } from "node:fs/promises";
import {
  scoreBoundary,
  selectReviewedBoundary,
  CLEAN_REMOVAL_FLOOR,
} from "../boundary-detector/index.js";
import { applyTailReview, generateTail, type TailClaimEdit } from "../replacement-tail/index.js";
import { reconcile } from "../disk-reconciliation/index.js";
import { collectRepoState } from "../repo-state/index.js";
import { analyzePi, piAnalysisView, prefixAt, type Complete } from "./analysis.js";
import { approvalSha256 } from "../wash-audit/index.js";
import { finishPiWash, type PiAuditDestination } from "./publish.js";
import { snapshotSession, type ActiveSession, type OpenSession } from "./session.js";

interface ReviewUI {
  select(
    title: string,
    choices: string[],
    options?: { signal: AbortSignal },
  ): Promise<string | undefined>;
  input(
    title: string,
    placeholder?: string,
    options?: { signal: AbortSignal },
  ): Promise<string | undefined>;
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

const silent = { info() {}, warn() {}, error() {} };
const tokenCap = 800;
const controls = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const cancel = "Cancel Wash";

function safeReview(text: string): boolean {
  return !controls.test(text.replaceAll("\n", ""));
}

/** Native read-only dialogs, limited by available terminal space. */
export function previewPages(text: string, columns: number, rows: number): string[] {
  if (!safeReview(text)) throw new Error("Wash cannot safely display the exact plan");
  if (columns < 48 || rows < 16)
    throw new Error("Expand the terminal to review the exact Wash plan");
  const pages: string[] = [];
  const width = columns - 12;
  const height = Math.min(rows - 10, 10);
  let count = 0;
  let page: string[] = [];
  for (const line of text.split("\n")) {
    const cells = [...line].reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 1 : 2), 0);
    // Let Pi soft-wrap the text; reserve space for word wrapping and the native selector.
    const wrappedRows = Math.max(1, cells <= width ? 1 : Math.ceil((2 * cells) / width));
    if (wrappedRows > height)
      throw new Error("Expand the terminal to display the full Wash message");
    if (count + wrappedRows > height) {
      pages.push(page.join("\n"));
      page = [];
      count = 0;
    }
    page.push(line);
    count += wrappedRows;
  }
  if (page.length) pages.push(page.join("\n"));
  return pages;
}

interface Host {
  open: OpenSession;
  defaultSessions: string;
  complete?: Complete;
  audit: PiAuditDestination;
  terminal(): { columns: number; rows: number };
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
  const entry = /^--entry ([a-zA-Z0-9_-]+)$/.exec(arg)?.[1];
  if (arg && !entry && arg !== "--heuristics-only") {
    ui.notify("Usage: /wash [--entry ID | --heuristics-only]", "warning");
    return;
  }
  const dialog = { signal };
  const snapshot = await snapshotSession(ctx.sessionManager, host.open, host.defaultSessions);
  let committedId: string | undefined;
  try {
    const view = piAnalysisView(snapshot);
    if (!view.legalCuts.length) throw new Error("No verifiable Pi cut on the active branch");
    if (entry && !view.legalCuts.some(({ id }) => id === entry))
      throw new Error("Pi cut is not a legal active-branch entry");
    const useModel = !arg && host.complete !== undefined;
    if (
      useModel &&
      (await ui.select(
        "Automatic Wash will send bounded, redacted transcript excerpts to the configured Pi model.",
        [cancel, "Run Pi analyzer"],
        dialog,
      )) !== "Run Pi analyzer"
    )
      return;
    const { proposal, backend, fallback } = await analyzePi(
      view,
      host.complete,
      Boolean(arg),
      signal,
    );
    ui.notify(
      fallback ? `Wash analyzer: heuristic fallback (${fallback})` : `Wash analyzer: ${backend}`,
      "info",
    );
    if (!entry && !proposal.boundaryCandidates.length) {
      ui.notify("Nothing to wash: no contamination onset", "info");
      return;
    }
    const explicitIndex = view.legalCuts.find(({ id }) => id === entry)?.index;
    const options = { hints: {}, strategy: "default" as const, explicitIndex };
    let decision = scoreBoundary(proposal, view, options, { logger: silent });
    if (!entry && decision.consequence_fraction < CLEAN_REMOVAL_FLOOR) {
      ui.notify("Nothing to wash: the cut would remove too little context", "info");
      return;
    }
    if (!entry && decision.alternatives.length) {
      const choices = ["default", ...decision.alternatives.map(({ boundary_id }) => boundary_id)];
      const label = (id: string) => {
        const index =
          id === "default"
            ? decision.preserve_through.message_index
            : decision.alternatives.find(({ boundary_id }) => boundary_id === id)
                ?.preserve_through_index;
        return `${id}: ${view.legalCuts.find((cut) => cut.index === index)?.id}`;
      };
      const choice = await ui.select(
        "Wash: choose the last retained Pi entry",
        [cancel, ...choices.map(label)],
        dialog,
      );
      const id = choices.find((id) => label(id) === choice);
      if (!id) return;
      decision = selectReviewedBoundary(decision, id, view);
    }
    const cut = view.legalCuts.find(
      ({ index }) => index === decision.preserve_through.message_index,
    )?.id;
    if (!cut) throw new Error("No matching native Pi cut");
    const prefix = prefixAt(snapshot, view, cut);
    const repo = await collectRepoState(ctx.cwd, { logger: silent });
    const clause = reconcile(repo, proposal.relevantFiles);
    // No matching changed path does not prove that any edit was reverted.
    if (clause.working_tree_contains_failed_path_changes === "no") {
      clause.clauseText =
        "I have not established that any earlier changes were reverted. Verify the working tree before proceeding.";
    }
    const tail = generateTail(proposal, clause, "auto", { transcript: view, tokenCap });
    const edits: TailClaimEdit[] = [];
    for (const claim of tail.claims) {
      if (!safeReview(claim.text)) throw new Error("Wash cannot safely display a reviewed claim");
      const choice = await ui.select(
        `Wash ${claim.kind}:\n${claim.text}`,
        [cancel, "Keep claim", "Edit claim", "Drop claim"],
        dialog,
      );
      if (choice === "Drop claim") edits.push({ claimId: claim.id, text: null });
      else if (choice === "Edit claim") {
        const text = await ui.input("Replace this claim with your own wording", claim.text, dialog);
        if (text === undefined) return;
        edits.push({ claimId: claim.id, text });
      } else if (choice !== "Keep claim") return;
    }
    const final = edits.length ? applyTailReview(tail, edits, tokenCap) : tail;
    const plan = Object.freeze({
      harness: "pi",
      cutKind: "entry",
      sourceId: snapshot.sourceId,
      sourceRevision: snapshot.revision,
      cutId: cut,
      message: final.syntheticUserMessage,
    } as const);
    const { columns, rows } = host.terminal();
    const pages = previewPages(
      `Source: ${plan.sourceId}\nRevision: ${plan.sourceRevision}\nLast retained Pi entry: ${plan.cutId}\n\n${plan.message}`,
      columns,
      rows,
    );
    for (const [i, page] of pages.entries()) {
      const finalPage = i === pages.length - 1;
      const next = finalPage ? "Approve exact plan and publish" : "Continue preview";
      if (
        (await ui.select(`Wash plan ${i + 1}/${pages.length}\n${page}`, [cancel, next], dialog)) !==
        next
      )
        return;
    }
    committedId = await finishPiWash({
      snapshot,
      plan,
      prefix,
      claims: final.claims,
      approvedSha256: approvalSha256(plan),
      open: host.open,
      audit: host.audit,
      async assertCurrent() {
        if (!ctx.isIdle()) throw new Error("Pi session became busy; no clone was published");
        await snapshot.assertFresh(ctx.sessionManager);
        signal.throwIfAborted();
      },
    });
  } finally {
    try {
      await rm(snapshot.stage, { recursive: true, force: true });
    } catch (error) {
      if (!committedId) throw error;
      ui.notify("Wash committed, but private staging cleanup could not be confirmed", "warning");
    }
  }
  ui.notify(`Verified clone and audit committed. Resume: pi --session ${committedId}`, "info");
}
