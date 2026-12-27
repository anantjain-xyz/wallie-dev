import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { buildSecretPreview, decryptSecretValue, encryptSecretValue } from "@/lib/secrets/crypto";

const testEnv = {
  WALLIE_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

describe("secret encryption", () => {
  it("round-trips encrypted secret values and tags new payloads as v2", () => {
    const encrypted = encryptSecretValue("super-secret-value", testEnv);

    expect(encrypted.startsWith("v2.")).toBe(true);
    expect(encrypted).not.toContain("super-secret-value");
    expect(decryptSecretValue(encrypted, testEnv)).toBe("super-secret-value");
  });

  it("rejects malformed encrypted payloads", () => {
    expect(() => decryptSecretValue("not-a-secret", testEnv)).toThrow(
      "Encrypted secret payload is invalid.",
    );
  });

  describe("known-answer vectors", () => {
    // Computed once with a fixed key, IV (00..0b) and plaintext. These pin the
    // v1 SHA-256 derivation and the v2 HKDF salt/info: if either changes,
    // previously stored rows would become undecryptable and these fail.
    const knownPlaintext = "wallie known-answer plaintext";
    const knownV1 =
      "v1.AAECAwQFBgcICQoL._xrCw4QWPP8lcK6JE_FTwBlzTAPi6tX4sZ7K1uY.gpVeVzFLdW9dnouXDE5ECQ";
    const knownV2 =
      "v2.AAECAwQFBgcICQoL.YDMqCr_YIWdB7Fx9-fFMRTRaMhayiQvI19kXOI4.MyIg97spj1lGmy0dOLBhbA";

    it("decrypts the fixed v1 vector", () => {
      expect(decryptSecretValue(knownV1, testEnv)).toBe(knownPlaintext);
    });

    it("decrypts the fixed v2 vector", () => {
      expect(decryptSecretValue(knownV2, testEnv)).toBe(knownPlaintext);
    });

    it("refuses v1 ciphertext relabeled as v2", () => {
      expect(() => decryptSecretValue(knownV1.replace("v1.", "v2."), testEnv)).toThrow();
    });
  });

  describe("payload shape and authentication", () => {
    function splitPayload(encrypted: string) {
      const [version, iv, ciphertext, authTag] = encrypted.split(".") as [
        string,
        string,
        string,
        string,
      ];

      return { version, iv, ciphertext, authTag };
    }

    it("writes full 16-byte auth tags and 12-byte IVs", () => {
      const { iv, authTag } = splitPayload(encryptSecretValue("value", testEnv));

      expect(Buffer.from(iv, "base64url")).toHaveLength(12);
      expect(Buffer.from(authTag, "base64url")).toHaveLength(16);
    });

    it.each([8, 16])("rejects %i-byte IVs", (ivLength) => {
      const { version, ciphertext, authTag } = splitPayload(encryptSecretValue("value", testEnv));
      const wrongIv = randomBytes(ivLength).toString("base64url");

      expect(() =>
        decryptSecretValue([version, wrongIv, ciphertext, authTag].join("."), testEnv),
      ).toThrow("Encrypted secret payload is invalid.");
    });

    it("rejects a ciphertext with a flipped bit", () => {
      const { version, iv, ciphertext, authTag } = splitPayload(
        encryptSecretValue("value", testEnv),
      );
      const tampered = Buffer.from(ciphertext, "base64url");
      tampered[0] = tampered[0]! ^ 0x01;

      expect(() =>
        decryptSecretValue(
          [version, iv, tampered.toString("base64url"), authTag].join("."),
          testEnv,
        ),
      ).toThrow();
    });
  });

  it("rejects unknown version prefixes", () => {
    const encrypted = encryptSecretValue("value", testEnv);
    const tampered = `v9.${encrypted.slice("v2.".length)}`;

    expect(() => decryptSecretValue(tampered, testEnv)).toThrow(
      "Encrypted secret payload is invalid.",
    );
  });
});

describe("secret previews", () => {
  it("keeps only the trailing portion of long secrets", () => {
    expect(buildSecretPreview("provider-secret-value")).toBe("...-value");
  });

  it.each(["a", "abcd", "123456", "...abc", " 123456 "])(
    "masks the entire short secret %j",
    (secret) => {
      expect(buildSecretPreview(secret)).toBe("••••");
    },
  );

  it("keeps a suffix only when at least one secret character remains hidden", () => {
    expect(buildSecretPreview("1234567")).toBe("...234567");
  });

  it("has no preview for empty input", () => {
    expect(buildSecretPreview("   ")).toBeNull();
  });
});
