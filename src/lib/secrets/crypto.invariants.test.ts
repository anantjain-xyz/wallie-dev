import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { isEncryptionKey } from "@/env/encryption-key";

import { buildSecretPreview, decryptSecretValue, encryptSecretValue } from "./crypto";

const env = (key: string) => ({ WALLIE_ENCRYPTION_KEY: key });
const sha256 = (key: string) => createHash("sha256").update(key).digest();
const bytes = (part: string) => Buffer.from(part, "base64url");

function payloadUnder(version: string, derivedKey: Buffer, plaintext: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", derivedKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const parts = [iv, ciphertext, cipher.getAuthTag()].map((part) => part.toString("base64url"));
  return [version, ...parts].join(".");
}
/** What Wallie wrote before v2: AES-256-GCM under the plain SHA-256 of the configured key. */
const encryptV1 = (plaintext: string, key: string) => payloadUnder("v1", sha256(key), plaintext);
/** What Wallie writes, also under keys it no longer accepts for new secrets. */
const encryptV2 = (plaintext: string, key: string) => {
  const salt = "wallie/secret-encryption/v2/salt";
  const info = "wallie/secret-encryption/aes-256-gcm/v2";
  return payloadUnder("v2", Buffer.from(hkdfSync("sha256", key, salt, info, 32)), plaintext);
};

/** Any key a deployment may have stored secrets under before the shape was checked here. */
const storedKey = fc.stringMatching(/^[!-~]{1,63}$/);
const encryptionKey = fc
  .tuple(fc.uint8Array({ maxLength: 32, minLength: 32 }), fc.constantFrom("hex", "base64"))
  .map(([value, encoding]) => Buffer.from(value).toString(encoding as BufferEncoding));
const plaintext = fc.string({ maxLength: 60, minLength: 1, unit: "grapheme" });
/** A payload of either version this module still reads. */
const payload = fc
  .record({ key: encryptionKey, legacy: fc.boolean(), plaintext })
  .map(({ key, legacy, plaintext: text }) => ({
    encrypted: legacy ? encryptV1(text, key) : encryptSecretValue(text, env(key)),
    key,
    text,
  }));

describe("stored secrets", () => {
  it("are encrypted exactly when the configured key has the shape the server environment asks for, and decrypt under any key", () => {
    fc.assert(
      fc.property(fc.oneof(storedKey, encryptionKey), plaintext, (key, text) => {
        if (isEncryptionKey(key)) {
          expect(decryptSecretValue(encryptSecretValue(text, env(key)), env(key))).toBe(text);
        } else {
          expect(() => encryptSecretValue(text, env(key))).toThrow("WALLIE_ENCRYPTION_KEY must be");
        }
        expect(decryptSecretValue(encryptV2(text, key), env(key))).toBe(text);
        expect(decryptSecretValue(encryptV1(text, key), env(key))).toBe(text);
      }),
      {
        examples: [
          ["password", "x"],
          ["a".repeat(48), "x"],
        ],
      },
    );
  });

  // Fix: 45a7760f (#45)
  it("are encrypted under a key other than the plain SHA-256 of the configured one, and every non-empty secret decrypts, legacy v1 payloads included", () => {
    fc.assert(
      fc.property(encryptionKey, plaintext, (key, text) => {
        const encrypted = encryptSecretValue(text, env(key));
        const [, iv, ciphertext, authTag] = encrypted.split(".").map(bytes);
        const openWithPlainHash = () => {
          const decipher = createDecipheriv("aes-256-gcm", sha256(key), iv, { authTagLength: 16 });
          decipher.setAuthTag(authTag);
          return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        };
        expect(openWithPlainHash).toThrow();
        expect(decryptSecretValue(encrypted, env(key))).toBe(text);
        expect(decryptSecretValue(encryptV1(text, key), env(key))).toBe(text);
      }),
    );
  });

  // Fix: 0d02c00f (#1140)
  it("are refused when the authentication tag or the IV was cut to any shorter length", () => {
    fc.assert(
      fc.property(payload, ({ encrypted, key, text }) => {
        const parts = encrypted.split(".");
        expect(decryptSecretValue(encrypted, env(key))).toBe(text);
        for (const index of [1, 3]) {
          const whole = bytes(parts[index]);
          const accepted = Array.from({ length: whole.length }, (_, length) => length).filter(
            (length) => {
              const cut = parts.with(index, whole.subarray(0, length).toString("base64url"));
              try {
                decryptSecretValue(cut.join("."), env(key));
                return true;
              } catch {
                return false;
              }
            },
          );
          expect(accepted).toEqual([]);
        }
      }),
    );
  });

  // Fix: 0d02c00f (#1140)
  it("are refused when anything follows the fourth part of the payload", () => {
    fc.assert(
      fc.property(
        payload,
        fc.array(fc.stringMatching(/^[A-Za-z0-9_-]{0,12}$/), { maxLength: 3, minLength: 1 }),
        ({ encrypted, key }, extra) => {
          expect(() => decryptSecretValue([encrypted, ...extra].join("."), env(key))).toThrow(
            "Encrypted secret payload is invalid.",
          );
        },
      ),
    );
  });
});

describe("buildSecretPreview", () => {
  const padding = fc.constantFrom("", " ", "\n");
  const short = fc
    .string({ maxLength: 6, minLength: 1, unit: "binary" })
    .map((value) => value.trim())
    .filter((value) => value.length >= 1 && value.length <= 6);
  const head = fc
    .string({ maxLength: 40, minLength: 1, unit: "binary" })
    .filter((value) => value.trimStart() === value);
  const lastSix = fc
    .string({ maxLength: 6, minLength: 6, unit: "binary-ascii" })
    .filter((value) => value.trimEnd() === value);

  // Fix: 64bb3455 (#554)
  it("never tells a secret apart from others: all of up to six characters share one mask, and longer ones differ only by their last six", () => {
    fc.assert(
      fc.property(short, short, padding, (secret, other, space) => {
        expect(buildSecretPreview(space + secret + space)).toBe(buildSecretPreview(other));
      }),
    );
    fc.assert(
      fc.property(head, head, lastSix, padding, (one, other, tail, space) => {
        expect(buildSecretPreview(space + one + tail + space)).toBe(
          buildSecretPreview(other + tail),
        );
      }),
    );
  });
});
