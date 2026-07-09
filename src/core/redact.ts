/**
 * Secret-masking for any transcript-derived free text that leaves the analyzer
 * and lands in a durable, non-gitignored artifact — the replacement tail (which
 * enters fresh context) and the JSON/Markdown manifest under `.claude/washes`.
 * Masking is pure and idempotent; it does not classify or truncate. The tail's
 * additional first-line/length truncation lives in `replacement-tail/redact.ts`,
 * which composes over this helper so both surfaces share one token vocabulary.
 */

const REDACTED = "[redacted]";

/** Ordered secret-shaped patterns. Each match is replaced with `[redacted]`. */
const SECRET_PATTERNS: readonly RegExp[] = [
  // key=value style credentials (password=, api_key=, token=, secret=)
  /\b(?:password|passwd|api[_-]?key|secret|token|access[_-]?key)\s*[=:]\s*\S+/gi,
  // Bearer / Authorization tokens
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  // Provider-prefixed keys: OpenAI sk-, GitHub ghp_/gho_/ghu_/ghs_/ghr_, Slack xox[baprs]-
  /\bsk-[A-Za-z0-9]{16,}\b/g,
  /\bgh[opusr]_[A-Za-z0-9]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // AWS access key id
  /\bAKIA[0-9A-Z]{12,}\b/g,
  // PEM private-key headers
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  // Long high-entropy hex or base64 runs (40+ chars)
  /\b[0-9a-fA-F]{40,}\b/g,
  /\b[A-Za-z0-9+/]{40,}={0,2}\b/g,
];

/**
 * Mask secret-shaped tokens in a single string. No truncation, no line trimming;
 * pure and safe to apply repeatedly (idempotent on already-clean prose).
 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, REDACTED);
  }
  return out;
}
