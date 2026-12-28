import { NextResponse } from "next/server";
import { z } from "zod";

import { credentialSchema } from "@/lib/agent-credentials/credential-schema";
import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import { toProviderKeyVerification } from "@/lib/agent-credentials/provider-key-check-contracts";
import { removePersonalCredential } from "@/lib/agent-credentials/remove-personal";
import { readJsonBody } from "@/lib/http/json-body";
import { listOpenCodeProviderCredentialMeta } from "@/lib/opencode/tokens";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

const requestSchema = z.object({
  credential: credentialSchema,
});

export async function GET() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    return NextResponse.json(await loadOpenCodeConnectionStatus(user.id));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load OpenCode connection.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = await readJsonBody(request, requestSchema, "Invalid OpenCode Zen API key.");
  if (!parsed.ok) return parsed.response;

  const verification = toProviderKeyVerification(
    await checkProviderKey({ kind: "opencode_zen_api_key" }, parsed.data.credential),
  );
  if (verification.status === "rejected") {
    return NextResponse.json({ error: verification.message, verification }, { status: 422 });
  }

  const now = new Date().toISOString();
  const admin = createSupabaseAdminClient();
  const { error } = await admin.from("user_opencode_credentials").upsert(
    {
      encrypted_api_key: encryptSecretValue(parsed.data.credential),
      updated_at: now,
      user_id: user.id,
    },
    { onConflict: "user_id" },
  );

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  try {
    return NextResponse.json({
      ...(await loadOpenCodeConnectionStatus(user.id, admin)),
      verification,
    });
  } catch (loadError) {
    const message =
      loadError instanceof Error ? loadError.message : "Failed to load OpenCode connection.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return removePersonalCredential(
    createSupabaseAdminClient(),
    user.id,
    { table: "user_opencode_credentials" },
    request,
  );
}

async function loadOpenCodeConnectionStatus(
  userId: string,
  admin: SupabaseClient<Database> = createSupabaseAdminClient(),
) {
  const [{ data, error }, providers] = await Promise.all([
    admin
      .from("user_opencode_credentials")
      .select("credential_generation, updated_at")
      .eq("user_id", userId)
      .maybeSingle(),
    listOpenCodeProviderCredentialMeta(admin, userId),
  ]);

  if (error) throw error;

  const checkedAt = new Date().toISOString();
  if (!data) {
    return { checkedAt, connected: false, providers };
  }

  return {
    checkedAt,
    connected: true,
    credentialTag: data.credential_generation,
    providers,
    updatedAt: data.updated_at,
  };
}
