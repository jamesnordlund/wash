import type { EvidenceBackedClaim, TailClaimKind } from "./index.js";
import type { WashMode } from "../core/index.js";

export interface TailDraft {
  mode: WashMode;
  reconciliation: string;
  sections: { kind: TailClaimKind; claims: EvidenceBackedClaim[] }[];
  questions: string[];
}

const OPEN_INTRO =
  "I want to continue from the current valid project/session context, but I need to steer the work away from a path I have already ruled out.";
const OPEN_NEXT_ACTION =
  "Please re-evaluate from this point and find a different route. Prefer the smallest change that satisfies the original requirement. Before editing, briefly state the plan and the evidence you are using.";
const CLOSED_INTRO = "I have already determined the successful route at a high level.";
const CLOSED_NEXT_ACTION =
  "Please continue from this direction and avoid re-opening the ruled-out alternatives unless new evidence requires it.";
const NEUTRAL_INTRO = "I want to continue from the current project/session context.";
const NEUTRAL_NEXT_ACTION =
  "Please continue from this point and briefly state the plan and the evidence you are using.";

export function supportedDirection(claim: EvidenceBackedClaim): boolean {
  return claim.origin === "transcript" && claim.evidence.length > 0;
}

export function renderDraft(draft: TailDraft): {
  body: string;
  claims: EvidenceBackedClaim[];
  mode: "open" | "closed";
} {
  const resolved = draft.sections.some(
    ({ kind, claims }) => kind === "canonical-direction" && claims.some(supportedDirection),
  );
  const open = draft.mode === "open" || (draft.mode === "auto" && !resolved);
  const blocks = [open ? OPEN_INTRO : resolved ? CLOSED_INTRO : NEUTRAL_INTRO];
  const claims: EvidenceBackedClaim[] = [];

  function addItems(heading: string, items: string[]): void {
    if (items.length) blocks.push([heading, ...items.map((item) => `- ${item}`)].join("\n"));
  }

  function addClaims(heading: string, entries: EvidenceBackedClaim[]): void {
    addItems(
      heading,
      entries.map((item) => item.text),
    );
    claims.push(...entries);
  }

  const headings = {
    "user-constraint": "User-owned constraints:",
    "failed-path": open ? "I know the following path does not work:" : "Do not revisit:",
    "verified-fact": "I know the following facts are relevant:",
  };
  for (const { kind, claims } of draft.sections) {
    if (kind === "canonical-direction") {
      addClaims("Use this as the canonical direction:", claims.filter(supportedDirection));
      addClaims(
        "Reviewer guidance:",
        claims.filter(({ origin }) => origin === "reviewer"),
      );
    } else {
      addClaims(headings[kind], claims);
    }
  }

  if (open) addItems("Open questions:", draft.questions);
  blocks.push(
    draft.reconciliation,
    open ? OPEN_NEXT_ACTION : resolved ? CLOSED_NEXT_ACTION : NEUTRAL_NEXT_ACTION,
  );
  return { body: blocks.join("\n\n"), claims, mode: open ? "open" : "closed" };
}
