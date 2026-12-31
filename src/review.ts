export type Review = Readonly<{
  source: string;
  workspace: string;
  /** Speaker labels with quoted excerpts; null means the cut is at the tail. */
  cuts: readonly { id: string; retained: string; omitted: string | null }[];
}>;

export type Choice = Readonly<{ cutId: string; correction: string }>;

const unsafe = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\uFFFD]/u;

export function safeReview(text: string): boolean {
  return !unsafe.test(text.replaceAll("\n", ""));
}

/** Preserve JSON quoting even for terminal controls and invisible Unicode. */
export function quote(text: string): string {
  return JSON.stringify(text).replace(/[^\x20-\x7e]/gu, (char) => {
    if (!unsafe.test(char) && !/\p{Zs}/u.test(char)) return char;
    return char
      .split("")
      .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
      .join("");
  });
}

export function renderReview(review: Review, choice: Choice): string {
  const cut = review.cuts.find(({ id }) => id === choice.cutId);
  if (!cut || !choice.correction.trim() || !safeReview(choice.correction))
    throw new Error("Wash needs a valid cut and a safe, nonblank correction");
  if ([cut.retained, cut.omitted ?? ""].some((line) => line.includes("\n") || !safeReview(line)))
    throw new Error("Unsafe Wash excerpt");
  return [
    "Source: " + quote(review.source),
    "Workspace: " + quote(review.workspace),
    "Keep through: " + quote(cut.id),
    "Last retained: " + cut.retained,
    "First omitted: " + (cut.omitted ?? "none"),
    "Compaction may preserve earlier reasoning. Keep the source idle.",
    "Files and Git do not roll back. The agent can act under normal permissions.",
    "Correction (one JSON string per line; ↩ marks a soft wrap):",
    ...choice.correction.split("\n").map(quote),
    "End of correction.",
  ].join("\n");
}
