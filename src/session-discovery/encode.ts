import { join } from "node:path";

/**
 * Encode a working-directory path into the harness's per-project directory name.
 * The harness replaces path separators and the `.`/`_`/`:` characters with `-`,
 * so `/a/b.c` becomes `-a-b-c`. Portable: both POSIX (`/`) and Windows (`\`, drive
 * `:`) separators are handled without hardcoding a POSIX scheme.
 */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[/\\._:]/g, "-");
}

/**
 * Resolve the harness's per-project session directory:
 * `<homeDir>/.claude/projects/<encoded-cwd>/`. `homeDir` is injected (never read
 * from a hardcoded path) so the resolution is portable and testable.
 */
export function resolveProjectSessionDir(cwd: string, homeDir: string): string {
  return join(homeDir, ".claude", "projects", encodeCwd(cwd));
}
