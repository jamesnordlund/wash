import { WashAbort } from "../core/index.js";
import type { ParsedTranscript } from "../transcript-model/index.js";

/**
 * Fail closed on schema drift inside the region that will be replaced. Runs AFTER
 * tail generation and BEFORE any filesystem write. If any record in
 * `[removeFrom … washInvocationIndex)` has an `unknown` type, abort with nothing
 * written. Records at/after the `/wash` invocation are the wash
 * run's own activity and are excluded unconditionally; unknown records in the
 * untouched prefix (`< removeFrom`) are tolerated and copied verbatim downstream.
 */
export function modifiedRegionSchemaCheck(
  transcript: ParsedTranscript,
  removeFrom: number,
): void {
  const upper =
    transcript.washInvocationIndex ?? transcript.records.length;
  for (let i = removeFrom; i < upper; i++) {
    const record = transcript.records[i];
    if (record !== undefined && record.type === "unknown") {
      throw new WashAbort(
        "unknown-record-in-modified-region",
        `record at index ${i} has an unknown type inside the modified region; refusing to write`,
      );
    }
  }
}
