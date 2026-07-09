import { randomUUID } from "node:crypto";
import type { Clock, Logger, UuidGen } from "./types.js";

export const systemClock: Clock = {
  now(): Date {
    return new Date();
  },
};

export const systemUuidGen: UuidGen = {
  next(): string {
    return randomUUID();
  },
};

export const stderrLogger: Logger = {
  info(msg: string): void {
    process.stderr.write(`${msg}\n`);
  },
  warn(msg: string): void {
    process.stderr.write(`${msg}\n`);
  },
  error(msg: string): void {
    process.stderr.write(`${msg}\n`);
  },
};
