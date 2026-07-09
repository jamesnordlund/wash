import type { AnalyzerBackend, BackendSelectionDeps } from "./types.js";
import { HeuristicBackend } from "./heuristic.js";
import { ClaudeCliBackend, systemRunClaudeProcess } from "./claude-cli.js";

/**
 * Backend-selection rule: use the model backend when `claude` is on PATH and the user has not
 * forced heuristics; otherwise use the heuristic backend. The model backend is
 * produced by an injectable factory (`makeModelBackend`) so the test suite never
 * references a real process. The default factory only
 * *constructs* a ClaudeCliBackend — no process is spawned until `analyze` runs.
 */
export function selectBackend(deps: BackendSelectionDeps): AnalyzerBackend {
  if (deps.forceHeuristics) {
    deps.logger.info("analyzer: heuristics forced; using heuristic backend");
    return new HeuristicBackend();
  }
  if (deps.pathHasClaude()) {
    deps.logger.info("analyzer: found claude on PATH; using model backend");
    if (deps.makeModelBackend) {
      return deps.makeModelBackend();
    }
    return new ClaudeCliBackend({
      runClaudeProcess: systemRunClaudeProcess,
      logger: deps.logger,
    });
  }
  deps.logger.info("analyzer: claude not found on PATH; using heuristic backend");
  return new HeuristicBackend();
}
