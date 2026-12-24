import { z } from "zod";

import { enforceRateLimit } from "@/lib/rate-limit";
import { botMessageImageBucket } from "@/lib/storage/bot-message-image";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string; imageId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const paramsSchema = z.object({ botId: z.string().uuid(), imageId: z.string().uuid() });

function failure(status: number, code: string, error: string) {
  return Response.json({ code, error }, { status, headers });
}

/** The image row as its owner sees it through row level security, or a failure response. */
async function readOwnImage(params: Params["params"]) {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success)
    return { ok: false as const, response: failure(404, "not_found", "Image not found.") };
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user)
    return { ok: false as const, response: failure(401, "unauthenticated", "Unauthorized.") };
  const { data: image, error } = await supabase
    .from("bot_message_images")
    .select("id, bot_id, content_type, original_filename, storage_path, status")
    .eq("id", parsed.data.imageId)
    .eq("bot_id", parsed.data.botId)
    .maybeSingle();
  if (error) {
    return { ok: false as const, response: failure(500, "server", "Could not load the image.") };
  }
  if (!image || image.status === "deleting") {
    return { ok: false as const, response: failure(404, "not_found", "Image not found.") };
  }
  return { ok: true as const, image, user };
}

/** Streams an image of the viewer's own bot thread; only its owner can read it. */
export async function GET(_request: Request, { params }: Params) {
  const result = await readOwnImage(params);
  if (!result.ok) return result.response;
  const { image } = result;
  const { data, error } = await createSupabaseAdminClient()
    .storage.from(botMessageImageBucket)
    .download(image.storage_path);
  if (error || !data) return failure(500, "server", "Could not load the image.");
  return new Response(await data.arrayBuffer(), {
    headers: {
      "Cache-Control": "private, max-age=3600",
      "Content-Disposition": contentDisposition(image.original_filename),
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Type": image.content_type,
      "X-Content-Type-Options": "nosniff",
    },
    status: 200,
  });
}

/** Removes an image the viewer attached but has not sent. A sent image stays with its message. */
export async function DELETE(_request: Request, { params }: Params) {
  const result = await readOwnImage(params);
  if (!result.ok) return result.response;
  const { image, user } = result;
  if (image.status !== "ready") {
    return failure(409, "attached", "This image was already sent.");
  }
  const gated = await enforceRateLimit("botImages", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }
  const admin = createSupabaseAdminClient();
  // Lease the row first, so a send racing this removal finds it gone, not attached to a missing object.
  const { data: leased, error: leaseError } = await admin
    .from("bot_message_images")
    .update({ status: "deleting", delete_claimed_at: new Date().toISOString() })
    .eq("id", image.id)
    .eq("status", "ready")
    .is("message_id", null)
    .select("id")
    .maybeSingle();
  if (leaseError) return failure(500, "server", "Could not remove the image.");
  if (!leased) return failure(409, "attached", "This image was already sent.");
  const { error: removeError } = await admin.storage
    .from(botMessageImageBucket)
    .remove([image.storage_path]);
  // A failed removal leaves the lease for the expiry cleanup, which retries it.
  if (!removeError) {
    // best-effort: a row left leased is reclaimed and deleted by that cleanup.
    await admin.from("bot_message_images").delete().eq("id", image.id);
  }
  return new Response(null, { status: 204, headers });
}

function contentDisposition(fileName: string) {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
