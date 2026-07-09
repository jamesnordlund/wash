/**
 * Dependency-free token estimate (chars/4 heuristic). This is a safety bound,
 * not a billing-exact count.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
