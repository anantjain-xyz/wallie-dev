// Accepts hex with >=32 bytes (>=64 chars), or base64/base64url with >=32
// bytes encoded (>=43 chars). A shorter all-hex value is a hex key that was cut
// short, not base64. Rejects human-typed phrases that happen to be >=32 chars
// but contain whitespace, punctuation, or insufficient entropy shape.
// Generate via `openssl rand -hex 32` or `openssl rand -base64 32`.
const hexShape = /^[0-9a-fA-F]+$/;
const base64Shape = /^[A-Za-z0-9+/_-]{43,}={0,2}$/;

export const encryptionKeyShapeMessage =
  "WALLIE_ENCRYPTION_KEY must be hex-encoded (>=64 chars) or base64-encoded (>=43 chars). Generate with `openssl rand -hex 32`.";

export function isEncryptionKey(value: string) {
  return hexShape.test(value) ? value.length >= 64 : base64Shape.test(value);
}
