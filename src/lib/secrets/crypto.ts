import "server-only";

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

import { encryptionKeyShapeMessage, isEncryptionKey } from "@/env/encryption-key";

const algorithm = "aes-256-gcm";
const ivByteLength = 12;
const authTagByteLength = 16;
const keyByteLength = 32;
// version.iv.ciphertext.authTag
const payloadPartCount = 4;
const currentVersion = "v2";

// HKDF parameters are part of the v2 ciphertext contract — changing either
// value would make every existing v2 row undecryptable. Add a v3 instead.
const hkdfSalt = Buffer.from("wallie/secret-encryption/v2/salt");
const hkdfInfo = Buffer.from("wallie/secret-encryption/aes-256-gcm/v2");

function deriveV1Key(secret: string) {
  return createHash("sha256").update(secret).digest();
}

function deriveV2Key(secret: string) {
  return Buffer.from(hkdfSync("sha256", secret, hkdfSalt, hkdfInfo, keyByteLength));
}

function deriveKeyForVersion(version: string, secret: string) {
  switch (version) {
    case "v1":
      return deriveV1Key(secret);
    case "v2":
      return deriveV2Key(secret);
    default:
      throw new Error("Encrypted secret payload is invalid.");
  }
}

function encodePart(value: Buffer) {
  return value.toString("base64url");
}

function decodePart(value: string) {
  return Buffer.from(value, "base64url");
}

function getEncryptionSecret(input: Record<string, string | undefined> = process.env) {
  const secret = input.WALLIE_ENCRYPTION_KEY?.trim();

  if (!secret) {
    throw new Error("WALLIE_ENCRYPTION_KEY is required.");
  }

  return secret;
}

export function buildSecretPreview(value: string) {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  return trimmed.length > 6 ? `...${trimmed.slice(-6)}` : "••••";
}

export function encryptSecretValue(
  plaintext: string,
  input: Record<string, string | undefined> = process.env,
) {
  const secret = getEncryptionSecret(input);
  // Most callers never parse the server environment, so check the key here too.
  // Only here: secrets already stored under a weaker key must stay readable.
  if (!isEncryptionKey(secret)) throw new Error(encryptionKeyShapeMessage);
  const key = deriveKeyForVersion(currentVersion, secret);
  const iv = randomBytes(ivByteLength);
  const cipher = createCipheriv(algorithm, key, iv, { authTagLength: authTagByteLength });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [currentVersion, encodePart(iv), encodePart(ciphertext), encodePart(authTag)].join(".");
}

export function decryptSecretValue(
  encrypted: string,
  input: Record<string, string | undefined> = process.env,
) {
  const parts = encrypted.split(".");

  if (parts.length !== payloadPartCount) {
    throw new Error("Encrypted secret payload is invalid.");
  }

  const [encodedVersion, encodedIv, encodedCiphertext, encodedAuthTag] = parts;

  if (!encodedVersion || !encodedIv || !encodedCiphertext || !encodedAuthTag) {
    throw new Error("Encrypted secret payload is invalid.");
  }

  const iv = decodePart(encodedIv);
  const authTag = decodePart(encodedAuthTag);

  // Without an explicit authTagLength, Node accepts GCM tags truncated to as
  // little as 4 bytes, which weakens forgery resistance. Every payload this
  // module has written carries the full 16-byte tag from getAuthTag().
  if (iv.length !== ivByteLength || authTag.length !== authTagByteLength) {
    throw new Error("Encrypted secret payload is invalid.");
  }

  const key = deriveKeyForVersion(encodedVersion, getEncryptionSecret(input));
  const decipher = createDecipheriv(algorithm, key, iv, { authTagLength: authTagByteLength });
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([
    decipher.update(decodePart(encodedCiphertext)),
    decipher.final(),
  ]);

  return plaintext.toString("utf8");
}
