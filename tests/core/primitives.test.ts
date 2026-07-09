import { describe, it, expect, vi, afterEach } from "vitest";
import {
  systemClock,
  systemUuidGen,
  stderrLogger,
  WashAbort,
  type Clock,
  type UuidGen,
} from "../../src/core/index.js";

describe("core primitives", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("systemClock returns a Date", () => {
    expect(systemClock.now()).toBeInstanceOf(Date);
  });

  it("systemUuidGen returns a v4-shaped uuid string", () => {
    const id = systemUuidGen.next();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("a test Clock returns a fixed Date", () => {
    const fixed = new Date("2026-07-07T21:14:33.000Z");
    const clock: Clock = { now: () => fixed };
    expect(clock.now()).toBe(fixed);
    expect(clock.now().toISOString()).toBe("2026-07-07T21:14:33.000Z");
  });

  it("a test UuidGen yields a deterministic sequence", () => {
    let n = 0;
    const uuid: UuidGen = { next: () => `uuid-${n++}` };
    expect(uuid.next()).toBe("uuid-0");
    expect(uuid.next()).toBe("uuid-1");
    expect(uuid.next()).toBe("uuid-2");
  });

  it("stderrLogger writes to stderr only, never stdout", () => {
    const errSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const outSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    stderrLogger.info("info-msg");
    stderrLogger.warn("warn-msg");
    stderrLogger.error("error-msg");

    expect(errSpy).toHaveBeenCalledTimes(3);
    expect(errSpy).toHaveBeenCalledWith("info-msg\n");
    expect(errSpy).toHaveBeenCalledWith("warn-msg\n");
    expect(errSpy).toHaveBeenCalledWith("error-msg\n");
    expect(outSpy).not.toHaveBeenCalled();
  });

  it("WashAbort carries its code and message", () => {
    const err = new WashAbort(
      "unknown-record-in-modified-region",
      "unknown type at index 5",
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(WashAbort);
    expect(err.code).toBe("unknown-record-in-modified-region");
    expect(err.message).toBe("unknown type at index 5");
    expect(err.name).toBe("WashAbort");
  });
});
