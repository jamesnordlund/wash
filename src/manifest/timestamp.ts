import type { Clock } from "../core/index.js";

/**
 * No-colon, NTFS-safe UTC timestamp: `2026-07-07T21-14-33Z`.
 * Colons are replaced with hyphens and the millisecond fraction is dropped.
 */
export function washTimestamp(clock: Clock): string {
  const iso = clock.now().toISOString(); // 2026-07-07T21:14:33.000Z
  return iso.slice(0, 19).replace(/:/g, "-") + "Z";
}
