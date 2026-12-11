import { NextResponse } from "next/server";
import { z } from "zod";

import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import { toProviderKeyVerification } from "@/lib/agent-credentials/provider-key-check-contracts";
import { removePersonalCredential } from "@/lib/agent-credentials/remove-personal";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const requestSchema = z.object({
  credential: z
    .string({ invalid_type_error: "Credential must be a string." })
    .trim()
    .min(20, "Credential is too short.")
    .max(4096, "Credential is too long.")
    .refine((credential) => credential.startsWith("sk-ant-"), {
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
    return NextResponse.json({ error: error.message }, { status: 500 });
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid Anthropic API key." },
      { status: 400 },
    );
  }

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
    return NextResponse.json({ error: error.message }, { status: 500 });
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
