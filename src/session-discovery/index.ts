export type { SessionSource, SourceKind, DiscoveryDeps } from "./discover.js";
export {
  discoverSource,
  snapshotCopy,
  disposeSource,
  normalizeSessionId,
} from "./discover.js";
export { encodeCwd, resolveProjectSessionDir } from "./encode.js";
