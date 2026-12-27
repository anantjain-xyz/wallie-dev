import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";
import type { Tables } from "@/lib/supabase/database.types";

export type SecretPreviewRow = Pick<
  Tables<"workspace_secrets">,
  "id" | "key" | "updated_at" | "value_preview"
>;

export function mapSecretPreview(row: SecretPreviewRow): WorkspaceSecretPreview {
  return {
    id: row.id,
    key: row.key,
    updatedAt: row.updated_at,
    valuePreview: row.value_preview,
  };
}
