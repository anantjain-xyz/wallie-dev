import "server-only";

/** Image types Wallie accepts from members: PNG, JPEG and WebP, checked against their magic bytes. */
export const uploadableImageMimeTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export type UploadableImageMimeType = (typeof uploadableImageMimeTypes)[number];

export function isUploadableImageMimeType(value: string): value is UploadableImageMimeType {
  return (uploadableImageMimeTypes as readonly string[]).includes(value);
}

/** The words each surface uses when an image is refused. */
export type ImageUploadErrorCopy = {
  tooLarge: string;
};

/** Throws, with words for the member, unless the file is a non-empty image of its declared type under `maxBytes`. */
export function validateImageFile(
  file: File,
  bytes: Buffer,
  maxBytes: number,
  copy: ImageUploadErrorCopy,
): asserts file is File & { type: UploadableImageMimeType } {
  if (!isUploadableImageMimeType(file.type)) {
    throw new Error("Upload a PNG, JPEG, or WebP image.");
  }
  if (file.size < 1 || bytes.length < 1) {
    throw new Error("The selected image is empty.");
  }
  if (file.size > maxBytes || bytes.length > maxBytes) {
    throw new Error(copy.tooLarge);
  }
  if (file.size !== bytes.length) {
    throw new Error("The uploaded image size was inconsistent.");
  }
  if (!hasExpectedImageSignature(bytes, file.type)) {
    throw new Error("The file contents do not match the selected image type.");
  }
}

export function extensionForContentType(contentType: string) {
  switch (contentType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      throw new Error("Unsupported image type.");
  }
}

/** The leaf name without control characters, at most 255 code points; a generic name when nothing is left. */
export function normalizeImageFileName(fileName: string, contentType: string) {
  const leafName = fileName.split(/[\\/]/).pop() ?? "";
  const normalized = leafName.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return Array.from(normalized || `image.${extensionForContentType(contentType)}`)
    .slice(0, 255)
    .join("");
}

/** The header that shows an image inline under its original file name. */
export function inlineContentDisposition(fileName: string) {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export function hasExpectedImageSignature(bytes: Uint8Array, contentType: UploadableImageMimeType) {
  const ascii = (start: number, end: number) =>
    String.fromCharCode(...Array.from(bytes.subarray(start, end)));
  switch (contentType) {
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png": {
      const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      return bytes.length >= 8 && png.every((byte, index) => bytes[index] === byte);
    }
    case "image/webp":
      return bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  }
}
