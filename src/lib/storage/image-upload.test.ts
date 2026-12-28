import { describe, expect, it } from "vitest";

import {
  extensionForContentType,
  hasExpectedImageSignature,
  normalizeImageFileName,
  validateImageFile,
} from "./image-upload";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const WEBP = Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ", "latin1");
const copy = "Too large.";
const file = (bytes: Buffer, type: string, name = "a") =>
  new File([new Uint8Array(bytes)], name, { type });

describe("validateImageFile", () => {
  it.each([
    [PNG, "image/png"],
    [JPEG, "image/jpeg"],
    [WEBP, "image/webp"],
  ])("accepts matching magic bytes for %#", (bytes, type) => {
    expect(() => validateImageFile(file(bytes, type), bytes, 1024, copy)).not.toThrow();
  });

  it("refuses bytes that do not match the declared type", () => {
    expect(() => validateImageFile(file(JPEG, "image/png"), JPEG, 1024, copy)).toThrow(
      "The file contents do not match the selected image type.",
    );
  });

  it("refuses bytes of another length than the file", () => {
    const partial = JPEG.subarray(0, 3);
    expect(() => validateImageFile(file(JPEG, "image/jpeg"), partial, 1024, copy)).toThrow(
      "The uploaded image size was inconsistent.",
    );
  });

  it("refuses other types, empty files and files over the limit with the surface's words", () => {
    expect(() => validateImageFile(file(PNG, "image/gif"), PNG, 1024, copy)).toThrow(
      "Upload a PNG, JPEG, or WebP image.",
    );
    const empty = Buffer.alloc(0);
    expect(() => validateImageFile(file(empty, "image/png"), empty, 1024, copy)).toThrow(
      "The selected image is empty.",
    );
    expect(() => validateImageFile(file(PNG, "image/png"), PNG, 4, copy)).toThrow("Too large.");
  });
});

describe("image names and types", () => {
  it("truncates by Unicode code point without splitting a surrogate pair", () => {
    const normalized = normalizeImageFileName(`${"a".repeat(254)}😀-trailing.png`, "image/png");
    expect(Array.from(normalized)).toHaveLength(255);
    expect(normalized.endsWith("😀")).toBe(true);
    expect(() => encodeURIComponent(normalized)).not.toThrow();
  });

  it("keeps the leaf name without control characters, or a generic one", () => {
    expect(normalizeImageFileName("C:\\shots\\a\u0007b.png", "image/png")).toBe("a b.png");
    expect(normalizeImageFileName("  ", "image/webp")).toBe("image.webp");
    expect(Array.from(normalizeImageFileName("x".repeat(400), "image/png"))).toHaveLength(255);
  });

  it("maps types to extensions and checks signatures on plain byte arrays", () => {
    expect(extensionForContentType("image/jpeg")).toBe("jpg");
    expect(() => extensionForContentType("image/gif")).toThrow();
    expect(hasExpectedImageSignature(new Uint8Array(PNG), "image/png")).toBe(true);
    expect(hasExpectedImageSignature(new Uint8Array(PNG), "image/webp")).toBe(false);
  });
});
