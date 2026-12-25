import { createPrivateKey, generateKeyPairSync, webcrypto } from "node:crypto";

import fc from "fast-check";
import { expect, it } from "vitest";

import { normalizePrivateKey } from "./config";

/** How a PEM can arrive from an environment variable or a secret store. */
const newlineStyles = {
  escaped: (pem: string) => pem.replace(/\n/g, "\\n"),
  literal: (pem: string) => pem,
  mixed: (pem: string) => pem.replace(/\n/, "\\n"),
  untrimmed: (pem: string) => pem.trimEnd(),
};

function pemBytes(pem: string) {
  return Buffer.from(pem.replace(/-----[^-]+-----|\s+/g, ""), "base64");
}

// Fix: eae689d7 (#602)
it("turns every RSA key, PKCS#1 or PKCS#8, into a PKCS#8 PEM of the same key that WebCrypto imports", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 64, max: 256 }).map((bytes) => bytes * 8),
      fc.constantFrom(3, 17, 65537),
      fc.constantFrom(...Object.values(newlineStyles)),
      async (modulusLength, publicExponent, style) => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength, publicExponent });
        const der = privateKey.export({ type: "pkcs8", format: "der" });
        for (const type of ["pkcs1", "pkcs8"] as const) {
          const pem = privateKey.export({ type, format: "pem" }).toString();
          const normalized = normalizePrivateKey(style(pem));

          // What the GitHub App JWT signer does on workerd: strip the armour, import as PKCS#8.
          const imported = await webcrypto.subtle
            .importKey(
              "pkcs8",
              pemBytes(normalized),
              { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
              true,
              ["sign"],
            )
            .catch((error: Error) => error.name);
          expect(imported, `${type} key of ${modulusLength} bits`).toHaveProperty(
            "type",
            "private",
          );
          expect(normalized).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
          expect(
            createPrivateKey(normalized).export({ type: "pkcs8", format: "der" }).equals(der),
          ).toBe(true);
        }
      },
    ),
    { numRuns: 30 },
  );
});
