import { NextResponse } from "next/server";
import { z } from "zod";

import { credentialSchema } from "@/lib/agent-credentials/credential-schema";
import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import { toProviderKeyVerification } from "@/lib/agent-credentials/provider-key-check-contracts";
import { removePersonalCredential } from "@/lib/agent-credentials/remove-personal";
import { readJsonBody } from "@/lib/http/json-body";
import { serverFailure } from "@/lib/http/server-failure";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const requestSchema = z.object({
  credential: credentialSchema.refine((credential) => credential.startsWith("sk-ant-"), {
    message: "Anthropic API keys should start with sk-ant-.",
  }),
});

export async function GET() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("user_claude_code_credentials")
    .select("credential_generation, updated_at")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    return serverFailure(
      "claude-code-connection read",
      error,
      "Couldn’t load the Claude Code connection. Try again.",
    );
  }

  const checkedAt = new Date().toISOString();
  if (!data) {
    return NextResponse.json({ checkedAt, connected: false });
  }

  return NextResponse.json({
    checkedAt,
    connected: true,
    credentialTag: data.credential_generation,
    updatedAt: data.updated_at,
  });
}

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = await readJsonBody(request, requestSchema, "Invalid Anthropic API key.");
  if (!parsed.ok) return parsed.response;

  // Live check before saving: a key Anthropic refuses is never stored, while an
  // outage or timeout still saves the key and reports it as not verified.
  const verification = toProviderKeyVerification(
    await checkProviderKey({ kind: "anthropic_api_key" }, parsed.data.credential),
  );
  if (verification.status === "rejected") {
    return NextResponse.json({ error: verification.message, verification }, { status: 422 });
  }

  const now = new Date().toISOString();
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("user_claude_code_credentials")
    .upsert(
      {
        encrypted_api_key: encryptSecretValue(parsed.data.credential),
        updated_at: now,
        user_id: user.id,
      },
      { onConflict: "user_id" },
    )
    .select("credential_generation, updated_at")
    .single();

  if (error) {
    return serverFailure(
      "claude-code-connection save",
      error,
      "Couldn’t confirm the Claude Code credential was saved. Refresh to check.",
    );
  }

  return NextResponse.json({
    checkedAt: new Date().toISOString(),
    connected: true,
    credentialTag: data.credential_generation,
    updatedAt: data.updated_at,
    verification,
  });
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
    { table: "user_claude_code_credentials" },
    request,
  );
}
