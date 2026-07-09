/**
 * Phrases that must never appear in the active whitewashed context. They anchor
 * the resumed agent on prior-agent failure or expose the wash mechanism itself.
 * The forbidden active-context phrases plus the close equivalents.
 *
 * Matching is performed on a normalized, token-boundary basis (see
 * `lintForbiddenPhrases`) so whitespace/punctuation splitting, unicode
 * confusables (NFKC-folded), and zero-width chars cannot slip a phrase past.
 *
 * Exported for reuse by the validation gate (`no-forbidden-framing`).
 */
export const FORBIDDEN_ACTIVE_PHRASES: readonly string[] = [
  "previous assistant",
  "prior agent",
  "prior assistant",
  "earlier agent",
  "earlier assistant",
  "last agent",
  "last assistant",
  "failed trajectory",
  "bad agent path",
  "removed transcript",
  "washing the session",
  "context contamination",
  "the last agent",
  "the model failed",
  "we are washing",
];

/**
 * Fold text to a canonical form for phrase matching: NFKC-normalize (folds
 * unicode confusables / full-width forms to their ASCII equivalents), lowercase,
 * then collapse every run of non-alphanumeric characters — whitespace, hyphens,
 * punctuation, AND zero-width/joiner code points — to a single space. Zero-width
 * chars are treated as separators (not deleted) so an attacker splicing them
 * between words does not fuse two tokens into one that evades the phrase. The
 * result is a space-delimited token stream matched on word boundaries.
 */
function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function lintForbiddenPhrases(text: string): {
  ok: boolean;
  hits: string[];
} {
  const normalized = ` ${normalizeForMatch(text)} `;
  const hits = FORBIDDEN_ACTIVE_PHRASES.filter((phrase) => {
    // Each phrase is normalized the same way, then matched with surrounding
    // spaces so it lands on token boundaries (no mid-word false positives).
    const target = ` ${normalizeForMatch(phrase)} `;
    return normalized.includes(target);
  });
  return { ok: hits.length === 0, hits };
}

/**
 * Literal first-person action claims that assert something the user did not
 * personally do. The generator uses user-authority framing ("I have already
 * ruled out", "It's been established") which is truthful; these patterns catch
 * fabricated literal actions ("I ran the tests", "I inspected the file") for
 * which an equally effective truthful phrasing exists.
 */
const FABRICATED_ACTION_PATTERNS: readonly RegExp[] = [
  /\bI ran\b/i,
  /\bI re-?ran\b/i,
  /\bI executed\b/i,
  /\bI inspected\b/i,
  /\bI reviewed the\b/i,
  /\bI verified\b/i,
  /\bI tested\b/i,
  /\bI edited\b/i,
  /\bI wrote the (?:code|test|file)\b/i,
  /\bI checked the\b/i,
  /\bI confirmed by running\b/i,
];

export function lintTruthfulPhrasing(text: string): {
  ok: boolean;
  hits: string[];
} {
  const hits: string[] = [];
  for (const pattern of FABRICATED_ACTION_PATTERNS) {
    const match = text.match(pattern);
    if (match) hits.push(match[0]);
  }
  return { ok: hits.length === 0, hits };
}
