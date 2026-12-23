import "server-only";

import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { botMessageImageBucket } from "@/lib/storage/bot-message-image";

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

/**
 * Removes images uploaded for a bot message that was never sent: leases
 * expired rows, removes their objects, then the rows. A failed removal
 * releases the lease so a later pass tries again (as session attachments).
 */
export async function cleanupExpiredBotMessageImages(admin: AdminClient, maxCount = 100) {
  const { data: claimed, error: claimError } = await admin.rpc(
    "claim_expired_bot_message_images",
    { max_count: maxCount },
  );
  if (claimError) throw claimError;
  if (!claimed || claimed.length === 0) return { claimed: 0, deleted: 0, failed: 0 };

  const ids = claimed.map((image) => image.id);
  const deleteClaimedAt = claimed[0]?.delete_claimed_at;
  if (!deleteClaimedAt || new Set(claimed.map((image) => image.delete_claimed_at)).size !== 1) {
    throw new Error("Bot image cleanup returned an invalid deletion lease.");
  }
  const { error: storageError } = await admin.storage
    .from(botMessageImageBucket)
    .remove(claimed.map((image) => image.storage_path));
  if (storageError) {
    // best-effort: a lease left in place is reclaimed after 15 minutes anyway.
    await admin
      .from("bot_message_images")
      .update({ delete_claimed_at: null, status: "ready" })
      .in("id", ids)
      .eq("status", "deleting")
      .eq("delete_claimed_at", deleteClaimedAt)
      .is("message_id", null);
    return { claimed: ids.length, deleted: 0, failed: ids.length };
  }
  const { error: deleteError } = await admin
    .from("bot_message_images")
    .delete()
    .in("id", ids)
    .eq("status", "deleting")
    .eq("delete_claimed_at", deleteClaimedAt)
    .is("message_id", null);
  if (deleteError) return { claimed: ids.length, deleted: 0, failed: ids.length };
  return { claimed: ids.length, deleted: ids.length, failed: 0 };
}
