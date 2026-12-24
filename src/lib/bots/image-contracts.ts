/**
 * Images a member attaches to a message to their bot (docs/architecture/bots.md,
 * "Images"). Shared by the composer, the routes and the worker; safe for the browser.
 */

/** `post_bot_message` takes at most this many images per message. */
export const BOT_MESSAGE_MAX_IMAGES = 4;
/** Each image is at most 4 MB (the bucket's limit too). */
export const BOT_MESSAGE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** An uploaded image that is never sent expires after a day. */
export const BOT_MESSAGE_IMAGE_EXPIRY_MS = 24 * 60 * 60 * 1000;
export const BOT_MESSAGE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type BotMessageImageType = (typeof BOT_MESSAGE_IMAGE_TYPES)[number];
/** The file input's `accept`. */
export const BOT_MESSAGE_IMAGE_ACCEPT = BOT_MESSAGE_IMAGE_TYPES.join(",");

/** One image as an upload returns it and a sent message's payload stores it. */
export type BotMessageImage = {
  id: string;
  fileName: string;
  contentType: BotMessageImageType;
  sizeBytes: number;
};

export function isBotMessageImageType(value: string): value is BotMessageImageType {
  return (BOT_MESSAGE_IMAGE_TYPES as readonly string[]).includes(value);
}

export function botImagesApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/images`;
}

export function botImageApiPath(botId: string, imageId: string) {
  return `${botImagesApiPath(botId)}/${encodeURIComponent(imageId)}`;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * The images of a member message's payload (`{"images":[…]}`), in order.
 * Anything malformed is skipped, never thrown: the text still shows.
 */
export function parseBotMessageImages(payload: unknown): BotMessageImage[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const images = (payload as { images?: unknown }).images;
  if (!Array.isArray(images)) return [];
  return images.slice(0, BOT_MESSAGE_MAX_IMAGES).flatMap((image): BotMessageImage[] => {
    if (!image || typeof image !== "object") return [];
    const { id, fileName, contentType, sizeBytes } = image as Record<string, unknown>;
    if (typeof id !== "string" || !uuid.test(id)) return [];
    if (typeof fileName !== "string" || !fileName) return [];
    if (typeof contentType !== "string" || !isBotMessageImageType(contentType)) return [];
    if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
      return [];
    }
    return [{ id, fileName, contentType, sizeBytes }];
  });
}
