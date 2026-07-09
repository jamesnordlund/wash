export type AbortCode =
  | "unknown-record-in-modified-region"
  | "validation-failed"
  | "no-clone-possible"
  | "ambiguous-discovery-noninteractive-declined";

export class WashAbort extends Error {
  readonly code: AbortCode;

  constructor(code: AbortCode, message: string) {
    super(message);
    this.name = "WashAbort";
    this.code = code;
  }
}

/** A recoverable command-line usage error → exit code 4. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
