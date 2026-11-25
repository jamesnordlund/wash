/**
 * Truncation applied at the render boundary where transcript-derived free text
 * (verified facts, ruled-out paths, tool observations, resolution evidence)
 * enters the replacement tail, which lands in the resumable — and non-gitignored
 * — clone. Secret-masking is shared with the manifest via `redactSecrets` in
 * core; this module adds the tail-only concern of reducing long/multi-line blobs
 * to a single capped line so raw tool output does not flood the active context.
 * The analyzer classification is left untouched; this is a pure sanitizer applied
 * only where such text is rendered (F-01).
 */

import { redactSecrets } from "../core/index.js";

const MAX_LEN = 200;

/**
 * Sanitize a single transcript-derived string for inclusion in the tail:
 * redact secret-shaped tokens, then reduce to the first line and cap the length.
 * Pure; safe to apply repeatedly (idempotent on already-clean prose).
 */
export function redactTailText(text: string): string {
  const firstLine = (redactSecrets(text).split("\n", 1)[0] ?? "").trim();
  if (firstLine.length <= MAX_LEN) return firstLine;
  return `${firstLine.slice(0, MAX_LEN).trimEnd()}…`;
}
