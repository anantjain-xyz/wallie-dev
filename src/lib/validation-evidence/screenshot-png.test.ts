import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  MAX_VISUAL_PROOF_BYTES,
  sanitizeBrowserScreenshot,
  sanitizeVisualProofPng,
} from "./screenshot-png";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let code = index;
  for (let bit = 0; bit < 8; bit++) code = (code >>> 1) ^ (code & 1 ? 0xedb88320 : 0);
  return code;
});
function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const body = Buffer.alloc(12 + data.length);
  body.writeUInt32BE(data.length);
  body.write(type, 4, "ascii");
  data.copy(body, 8);
  body.writeUInt32BE(crc32(body.subarray(4, 8 + data.length)), 8 + data.length);
  return body;
}
function makePng(width: number, height: number, extra?: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    ...(extra ? [extra] : []),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC";
const withMetadata =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAI3RFWHRjcmVkZW50aWFsAHN5bnRoZXRpYyB2aXNpYmxlIGNhbmFyeZ12gdQAAAAMSURBVHicYxBUMgYAAK4AZxUeoV8AAAAASUVORK5CYII=";

describe("trusted screenshot PNG normalization", () => {
  it("keeps Chromium-compatible pixel data and removes ancillary metadata", () => {
    expect(sanitizeBrowserScreenshot(Buffer.from(withMetadata, "base64"))).toEqual(
      Buffer.from(png, "base64"),
    );
  });

  it.each([
    "not a picture",
    // The same pixel with an out-of-viewport width.
    "iVBORw0KGgoAAAANSUhEUgAAA8EAAAABCAIAAABxKjt+AAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC",
    // Invalid scanline filter or inflated row length.
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMVVDIGAADCAGyJlg/cAAAAAElFTkSuQmCC",
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGMQVDJ2AQABWQCrEyolqwAAAABJRU5ErkJggg==",
    // An animation chunk and a truncated end marker.
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACGFjVEwAAAABAAAAALQt6aAAAAAMSURBVHicYxBUMgYAAK4AZxUeoV8AAAAASUVORK5CYII=",
    png.slice(0, -8),
  ])("rejects malformed or unsupported media", (value) => {
    expect(sanitizeBrowserScreenshot(Buffer.from(value, "base64"))).toBeNull();
  });

  it("checks CRC integrity and rejects appended bytes", () => {
    const bytes = Buffer.from(png, "base64");
    expect(sanitizeBrowserScreenshot(Buffer.concat([bytes, Buffer.from([0])]))).toBeNull();
    bytes[45] ^= 0x80;
    expect(sanitizeBrowserScreenshot(bytes)).toBeNull();
  });
});

describe("harness visual proof PNG normalization", () => {
  it("accepts full-page captures beyond the isolated browser viewport and strips metadata", () => {
    const metadata = chunk("tEXt", Buffer.from("credential\0synthetic", "latin1"));
    const result = sanitizeVisualProofPng(makePng(1280, 900, metadata));
    expect(result).not.toBeNull();
    expect(result).toMatchObject({ width: 1280, height: 900 });
    expect(MAX_VISUAL_PROOF_BYTES).toBe(2 * 1024 * 1024);
    expect(() => Buffer.from(result!.bytes)).not.toThrow();
    expect(result!.bytes.includes(Buffer.from("synthetic"))).toBe(false);
    expect(sanitizeBrowserScreenshot(makePng(1280, 900))).toBeNull();
  });

  it.each([
    { width: 2561, height: 10 },
    { width: 10, height: 8001 },
  ])("rejects dimensions beyond the visual proof bounds (%o)", (size) => {
    expect(sanitizeVisualProofPng(makePng(size.width, size.height))).toBeNull();
  });

  it("rejects oversized or non-PNG input", () => {
    expect(sanitizeVisualProofPng(Buffer.alloc(MAX_VISUAL_PROOF_BYTES + 1))).toBeNull();
    expect(sanitizeVisualProofPng(Buffer.from("not a png"))).toBeNull();
  });
});
