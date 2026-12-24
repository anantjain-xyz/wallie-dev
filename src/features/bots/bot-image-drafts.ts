import {
  BOT_MESSAGE_IMAGE_MAX_BYTES,
  BOT_MESSAGE_MAX_IMAGES,
  botImageApiPath,
  botImagesApiPath,
  isBotMessageImageType,
  type BotMessageImage,
} from "@/lib/bots/image-contracts";

/** An image in the composer: uploading, uploaded (ready to send), or failed. */
export type BotImageDraft = {
  /** This tab's key for the thumbnail. */
  clientId: string;
  fileName: string;
  sizeBytes: number;
  /** An object URL of the local file, or the image route once sent. */
  previewUrl: string;
  status: "uploading" | "ready" | "error";
  /** The uploaded image, once ready. */
  image?: BotMessageImage;
  /** Why it failed, in plain words. */
  error?: string;
  /** Kept so Retry can upload it again. */
  file?: File;
};

/** An image of a message this tab sent: the uploaded image and the preview it showed. */
export type BotSentImage = BotMessageImage & { previewUrl?: string };

/** Uploads and removals through the member's own image routes. */
export type BotImageUploads = {
  upload: (
    file: File,
  ) => Promise<{ ok: true; image: BotMessageImage } | { ok: false; error: string }>;
  /** Best effort: an unsent image also expires on its own after a day. */
  remove: (imageId: string) => void;
};

/**
 * The files that may join the composer's images, and in plain words why any
 * other is refused. Nothing is accepted when any file is refused, so a
 * member never wonders which of a batch went through.
 */
export function checkBotImageFiles(
  files: readonly File[],
  attached: number,
): { accepted: File[]; error: string | null } {
  if (files.length === 0) return { accepted: [], error: null };
  const wrongType = files.find((file) => !isBotMessageImageType(file.type));
  if (wrongType) {
    return {
      accepted: [],
      error: `${wrongType.name || "That file"} isn’t a PNG, JPEG or WebP image.`,
    };
  }
  const tooLarge = files.find((file) => file.size > BOT_MESSAGE_IMAGE_MAX_BYTES);
  if (tooLarge) {
    return { accepted: [], error: `${tooLarge.name || "That image"} is over 4 MB.` };
  }
  const empty = files.find((file) => file.size < 1);
  if (empty) return { accepted: [], error: `${empty.name || "That image"} is empty.` };
  if (attached + files.length > BOT_MESSAGE_MAX_IMAGES) {
    return {
      accepted: [],
      error: `A message can have up to ${BOT_MESSAGE_MAX_IMAGES} images.`,
    };
  }
  return { accepted: [...files], error: null };
}

/** The image files of a paste; text and other content are left to the textarea. */
export function pastedImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []).filter((file) => file.type.startsWith("image/"));
  if (files.length > 0) return files;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

/** The composer may send: no image is still uploading or failed. */
export function botImagesSettled(drafts: readonly BotImageDraft[]) {
  return drafts.every((draft) => draft.status === "ready");
}

async function readError(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  const error =
    body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error
      : null;
  if (response.status === 429) return "You’re attaching images quickly; wait a moment, then retry.";
  if (response.status === 413) return "Images can be up to 4 MB each.";
  return error && response.status < 500 ? error : "Couldn’t upload the image. Retry.";
}

/** The member's own image routes, for `BotChatView`'s `imageUploads`. */
export function botImageUploadsFor(botId: string): BotImageUploads {
  return {
    async upload(file) {
      const form = new FormData();
      form.append("file", file, file.name);
      try {
        const response = await fetch(botImagesApiPath(botId), {
          body: form,
          cache: "no-store",
          method: "POST",
        });
        if (!response.ok) return { ok: false, error: await readError(response) };
        const body = (await response.json()) as { image: BotMessageImage };
        return { ok: true, image: body.image };
      } catch {
        return { ok: false, error: "Couldn’t upload the image. Check your connection and retry." };
      }
    },
    remove(imageId) {
      void fetch(botImageApiPath(botId, imageId), { cache: "no-store", method: "DELETE" }).catch(
        () => undefined,
      );
    },
  };
}
