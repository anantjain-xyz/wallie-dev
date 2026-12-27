import { NextResponse } from "next/server";

import {
  type UpsertWorkspaceSecretResponse,
  upsertWorkspaceSecretSchema,
} from "@/lib/secrets/contracts";
import { buildSecretPreview, encryptSecretValue } from "@/lib/secrets/crypto";
import { mapSecretPreview } from "@/lib/secrets/preview";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export async function POST(request: Request) {
  const payload = await request.json().catch(() => null);
  const parsed = upsertWorkspaceSecretSchema.safeParse(payload);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];

    return NextResponse.json(
      {
        error: firstIssue?.message ?? "Secret input is invalid.",
      },
      { status: 400 },
    );
  }

  const access = await requireWorkspaceAccessById(parsed.data.workspaceId, {
    requireManager: true,
  });

  if (!access.ok) {
    return NextResponse.json(
      {
        error: access.error,
      },
      { status: access.status },
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existingSecret, error: existingSecretError } = await admin
    .from("workspace_secrets")
    .select("created_by_member_id")
    .eq("workspace_id", access.context.workspace.id)
    .eq("key", parsed.data.key)
    .maybeSingle();

  if (existingSecretError) {
    throw existingSecretError;
  }

  const { data, error } = await admin
    .from("workspace_secrets")
    .upsert(
      {
        created_by_member_id:
          existingSecret?.created_by_member_id ?? access.context.currentMember.id,
        encrypted_value: encryptSecretValue(parsed.data.value),
        key: parsed.data.key,
        value_preview: buildSecretPreview(parsed.data.value),
        workspace_id: access.context.workspace.id,
      },
      {
        onConflict: "workspace_id,key",
      },
    )
    .select("id, key, value_preview, updated_at")
    .single();

  if (error) {
    throw error;
  }

  const response: UpsertWorkspaceSecretResponse = {
    secret: mapSecretPreview(data),
  };

  return NextResponse.json(response, {
    status: existingSecret ? 200 : 201,
  });
}
