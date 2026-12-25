import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cloudflareEnvSchema } from "@/env/cloudflare";
import { workerControlEnvSchema } from "@/env/worker";

import { parseWorkerConfig } from "./config";

const blank = fc.stringMatching(/^[ \t\n]{0,4}$/);
const inRange = fc.integer({ max: 100, min: 1 }).map((value) => ({ text: `${value}`, value }));
/** No spelling here is a whole number from 1 to 100. */
const invalid = fc.oneof(
  fc.oneof(fc.integer({ max: 0 }), fc.integer({ min: 101 }), fc.constant(101)).map(String),
  fc.tuple(fc.integer({ max: 99, min: 0 }), fc.integer({ max: 9, min: 1 })).map((n) => n.join(".")),
  fc
    .tuple(fc.integer({ max: 100, min: 1 }), fc.constantFrom("abc", " jobs", "%", ",5", "-2", " 7"))
    .map((parts) => parts.join("")),
  fc.constantFrom("ten", "NaN", "Infinity", "-Infinity", "true", "null", "undefined", "1e3", "--1"),
  fc.stringMatching(/^[a-df-z]{1,8}$/),
);

afterEach(() => vi.unstubAllEnvs());

function nodeWorkerJobs(value: string | undefined) {
  vi.stubEnv("WORKER_MAX_CONCURRENT_JOBS", value);
  return parseWorkerConfig().maxConcurrentJobs;
}

function outcome(read: () => number) {
  try {
    return read();
  } catch {
    return "refused";
  }
}

describe("WORKER_MAX_CONCURRENT_JOBS", () => {
  // Fix: 41a704a8 (#1163)
  it("stops the Node worker from starting on every set value that is not a whole number from 1 to 100", () => {
    fc.assert(
      fc.property(invalid, inRange, blank, (wrong, right, unset) => {
        expect(() => nodeWorkerJobs(wrong), JSON.stringify(wrong)).toThrow(
          "WORKER_MAX_CONCURRENT_JOBS",
        );
        expect(nodeWorkerJobs(right.text)).toBe(right.value);
        expect(nodeWorkerJobs(unset)).toBe(nodeWorkerJobs(undefined));
      }),
      { numRuns: 300 },
    );
  });

  // Fix: 2f9e0d55 (#1172)
  it("means the same to the Node and the Cloudflare worker, or is refused by both, for every value", () => {
    const value = fc.oneof(
      invalid,
      blank,
      inRange.map(({ text }) => text),
      fc.integer({ max: 1000, min: -5 }).map(String),
      fc.constantFrom("1e1", "0x10", "+5", " 5 ", "007", "5.0", undefined),
      fc.string(),
    );
    fc.assert(
      fc.property(value, (text) => {
        const env = { WORKER_MAX_CONCURRENT_JOBS: text };
        const node = outcome(() => workerControlEnvSchema.parse(env).WORKER_MAX_CONCURRENT_JOBS);
        expect(node, JSON.stringify(text)).toBe(
          outcome(() => cloudflareEnvSchema.parse(env).WORKER_MAX_CONCURRENT_JOBS),
        );
      }),
      { examples: [[""], ["  "], ["101"], ["100"]], numRuns: 300 },
    );
  });
});
