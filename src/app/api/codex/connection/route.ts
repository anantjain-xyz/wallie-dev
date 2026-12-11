import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";
import { z } from "zod";

import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import { toProviderKeyVerification } from "@/lib/agent-credentials/provider-key-check-contracts";
import {
  codexCredentialTag,
  removePersonalCredential,
} from "@/lib/agent-credentials/remove-personal";
import { CODEX_CREDENTIAL_TYPES, mapCodexCredentialConnectionStatus } from "@/lib/codex/contracts";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const requestSchema = z
  .object({
    credential: z
      .string({ invalid_type_error: "Credential must be a string." })
      .trim()
      .min(20, "Credential is too short.")
      .max(4096, "Credential is too long."),
    credentialType: z.enum(CODEX_CREDENTIAL_TYPES),
    expiresAt: z.string().trim().datetime().nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.credentialType === "chatgpt_auth_json") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Use Sign in with ChatGPT to connect a ChatGPT subscription.",
        path: ["credentialType"],
      });
      return;
    }

    if (value.credentialType === "platform_api_key") {
      if (!value.credential.startsWith("sk-")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "OpenAI API keys should start with sk-.",
          path: ["credential"],
        });
      }
      return;
    }

    if (!value.expiresAt) return;
    const expiresAt = new Date(value.expiresAt).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Expiration must be in the future.",
        path: ["expiresAt"],
      });
    }
  });

const statusColumns =
  "account_email, access_token_expires_at, auth_cache_last_refresh, auth_reconnect_reason, auth_reconnect_required, credential_generation, credential_type, credential_version, updated_at";

export async function GET() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from("user_codex_credentials")
    .select(statusColumns)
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
    ...mapCodexCredentialConnectionStatus(data),
    checkedAt,
    credentialTag: codexCredentialTag(data),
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
      { error: parsed.error.issues[0]?.message ?? "Invalid Codex credential." },
      { status: 400 },
    );
  }

  const { credential, credentialType } = parsed.data;
  const expiresAt =
    credentialType === "codex_access_token" ? (parsed.data.expiresAt ?? null) : null;
  // Live check before saving: a key OpenAI refuses is never stored, while an
  // outage or timeout still saves it and reports it as not verified.
  const verification = toProviderKeyVerification(
    await checkProviderKey(
      credentialType === "platform_api_key"
        ? { kind: "openai_api_key" }
        : { kind: "codex_access_token" },
      credential,
    ),
  );
  if (verification.status === "rejected") {
    return NextResponse.json({ error: verification.message, verification }, { status: 422 });
  }
  const now = new Date().toISOString();
  const admin = createSupabaseAdminClient();

  const { data, error } = await admin
    .from("user_codex_credentials")
    .upsert(
      {
        access_token_expires_at: expiresAt,
        account_email: null,
        account_id: null,
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_generation: randomUUID(),
        credential_type: credentialType,
        credential_version: 1,
        encrypted_credential: encryptSecretValue(credential),
        scope: null,
        updated_at: now,
        user_id: user.id,
      },
      { onConflict: "user_id" },
    )
    .select(statusColumns)
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ...mapCodexCredentialConnectionStatus(data),
    checkedAt: new Date().toISOString(),
    credentialTag: codexCredentialTag(data),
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
    { table: "user_codex_credentials" },
    request,
  );
}
