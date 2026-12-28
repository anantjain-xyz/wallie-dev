import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { authCaptchaEnvSchema } from "@/env/auth-captcha";
import { cloudflareEnvSchema, factoryEventDispatchRelayEnvSchema } from "@/env/cloudflare";
import { deployEnvSchema } from "@/env/deploy";
import { dictationEnvSchema, parseServerEnv, serverEnvSchema } from "@/env/server";
import { titleGenerationEnvSchema } from "@/env/title-generation";
import { workerControlEnvSchema } from "@/env/worker";

const requiredEnv = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "secret-key",
  WALLIE_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
};
const optionalKeys = Object.keys(serverEnvSchema.shape).filter((key) => !(key in requiredEnv));

const BLANKS = ["", " ", "   ", "\t", "\n", " \r\n "];

const encryptionKey = (value: string) =>
  serverEnvSchema.shape.WALLIE_ENCRYPTION_KEY.safeParse(value).success;

describe("server environment", () => {
  // Fix: dce4c09f (#1)
  it("reads every blank optional variable as unset", () => {
    expect(optionalKeys.length).toBeGreaterThan(15);
    for (const key of optionalKeys) {
      for (const blank of BLANKS) {
        const label = `${key}=${JSON.stringify(blank)}`;
        const env = { ...requiredEnv, [key]: blank };
        expect(() => parseServerEnv(env), label).not.toThrow();
        expect(parseServerEnv(env), label).toEqual(parseServerEnv(requiredEnv));
      }
    }
  });

  it("reads every blank variable of the workers and of features with their own schema as unset", () => {
    for (const schema of [
      workerControlEnvSchema,
      cloudflareEnvSchema,
      factoryEventDispatchRelayEnvSchema,
      deployEnvSchema,
      titleGenerationEnvSchema,
      dictationEnvSchema,
      authCaptchaEnvSchema,
    ]) {
      for (const key of Object.keys(schema.shape)) {
        for (const blank of BLANKS) {
          const label = `${key}=${JSON.stringify(blank)}`;
          expect(() => schema.parse({ [key]: blank }), label).not.toThrow();
          expect(schema.parse({ [key]: blank }), label).toEqual(schema.parse({}));
        }
      }
    }
  });

  // Fix: 45a7760f (#45)
  it("accepts an encryption key exactly when it is 64 or more characters of hex, or 43 or more of base64 or base64url with at most two trailing equals signs", () => {
    const alphabet = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_");
    const isEncoded = (value: string) => {
      const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
      const body = [...value.slice(0, value.length - padding)];
      const hex = padding === 0 && body.every((character) => /[0-9a-fA-F]/.test(character));
      return body.length >= (hex ? 64 : 43) && body.every((character) => alphabet.has(character));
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
      // A hex key that was cut short.
      fc.stringMatching(/^(?:[0-9a-f]{43,63}|[0-9A-F]{43,63})$/),
    );
    fc.assert(
      fc.property(candidate, bytes(32, 64), encoding, (value, secret, name) => {
        expect(encryptionKey(value), JSON.stringify(value)).toBe(isEncoded(value));
        expect(encryptionKey(secret.toString(name))).toBe(isEncoded(secret.toString(name)));
        // What `openssl rand -hex 32` and `openssl rand -base64 32` print.
        for (const documented of ["hex", "base64"] as const) {
          expect(encryptionKey(secret.subarray(0, 32).toString(documented))).toBe(true);
        }
      }),
      {
        examples: [43, 63, 64].map((length) => [
          "0123456789abcdef".repeat(4).slice(0, length),
          Buffer.alloc(32),
          "hex",
        ]),
        numRuns: 500,
      },
    );
  });
});
