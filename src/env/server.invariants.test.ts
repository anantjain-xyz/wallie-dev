import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseServerEnv, serverEnvSchema } from "@/env/server";

const requiredEnv = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "secret-key",
  WALLIE_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
};
const optionalKeys = Object.keys(serverEnvSchema.shape).filter((key) => !(key in requiredEnv));

/** Not covered: this switch must be spelled out, and .env.example ships it as `true`. */
const REJECTS_BLANK = ["WALLIE_ORDERED_RUN_CAPTURE_ENABLED"];
/** Not covered with spaces: these five are unset only by an empty value. */
const REJECTS_SPACES = [
  "WORKER_JOB_TIMEOUT_MS",
  "WALLIE_WORKER_WAKE_URL",
  "WALLIE_WORKER_WAKE_SECRET",
  "WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL",
  "WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET",
];

const encryptionKey = (value: string) =>
  serverEnvSchema.shape.WALLIE_ENCRYPTION_KEY.safeParse(value).success;

describe("server environment", () => {
  // Fix: dce4c09f (#1)
  it("reads every blank optional variable as unset, except the run capture switch and spaces in the job timeout, worker wake and event relay settings", () => {
    expect(optionalKeys.length).toBeGreaterThan(20);
    // The schema validates more variables than parseServerEnv hands to it, so ask both.
    const parsers = [parseServerEnv, (env: Record<string, string>) => serverEnvSchema.parse(env)];
    for (const key of optionalKeys) {
      if (REJECTS_BLANK.includes(key)) continue;
      const blanks = REJECTS_SPACES.includes(key) ? [""] : ["", " ", "   ", "\t", "\n", " \r\n "];
      for (const blank of blanks) {
        const label = `${key}=${JSON.stringify(blank)}`;
        for (const parse of parsers) {
          const env = { ...requiredEnv, [key]: blank };
          expect(() => parse(env), label).not.toThrow();
          expect(parse(env), label).toEqual(parse(requiredEnv));
        }
      }
    }
  });

  // Fix: 45a7760f (#45)
  it("accepts an encryption key exactly when it is 43 or more characters of hex, base64 or base64url with at most two trailing equals signs", () => {
    const alphabet = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_");
    const isEncoded = (value: string) => {
      const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
      const body = [...value.slice(0, value.length - padding)];
      return body.length >= 43 && body.every((character) => alphabet.has(character));
    };
    const bytes = (min: number, max: number) =>
      fc.uint8Array({ maxLength: max, minLength: min }).map((value) => Buffer.from(value));
    const encoding = fc.constantFrom<BufferEncoding>("hex", "base64", "base64url");
    const phrase = fc
      .array(fc.constantFrom("correct", "horse", "battery", "staple", "Wallie!", "key."), {
        maxLength: 14,
        minLength: 5,
      })
      .chain((words) => fc.constantFrom(" ", ", ", ".", "-").map((gap) => words.join(gap)));
    const candidate = fc.oneof(
      phrase,
      fc.tuple(bytes(0, 80), encoding).map(([value, name]) => value.toString(name)),
      fc
        .tuple(bytes(32, 48), encoding, fc.nat(), fc.constantFrom(" ", "!", "\n", "é", "=", "$"))
        .map(([value, name, at, odd]) => {
          const text = value.toString(name);
          const index = at % (text.length + 1);
          return text.slice(0, index) + odd + text.slice(index);
        }),
      fc.string({ maxLength: 80, minLength: 32 }),
    );
    fc.assert(
      fc.property(candidate, bytes(32, 64), encoding, (value, secret, name) => {
        expect(encryptionKey(value), JSON.stringify(value)).toBe(isEncoded(value));
        expect(encryptionKey(secret.toString(name))).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});
