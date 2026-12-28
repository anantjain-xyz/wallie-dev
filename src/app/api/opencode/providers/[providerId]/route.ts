import { NextResponse } from "next/server";
import { z } from "zod";

import { credentialSchema } from "@/lib/agent-credentials/credential-schema";
import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import { toProviderKeyVerification } from "@/lib/agent-credentials/provider-key-check-contracts";
import { removePersonalCredential } from "@/lib/agent-credentials/remove-personal";
import { parseOpenCodeProviderId } from "@/lib/agent-config/contracts";
import { readJsonBody } from "@/lib/http/json-body";
import { serverFailure } from "@/lib/http/server-failure";
import { listOpenCodeProviderCredentialMeta } from "@/lib/opencode/tokens";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const putSchema = z.object({ credential: credentialSchema });

type RouteContext = { params: Promise<{ providerId: string }> };

export async function PUT(request: Request, context: RouteContext) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { providerId: rawProviderId } = await context.params;
  const providerId = parseOpenCodeProviderId(decodeURIComponent(rawProviderId));
  if (!providerId.ok) {
    return NextResponse.json({ error: providerId.error }, { status: 400 });
  }

  const parsed = await readJsonBody(request, putSchema, "Invalid OpenCode provider API key.");
  if (!parsed.ok) return parsed.response;

  // Only provider ids with a known official host are checked live; any other id
  // is saved and reported as not verified (see provider-key-check.ts).
  const verification = toProviderKeyVerification(
    await checkProviderKey(
      { kind: "opencode_provider_api_key", providerId: providerId.value },
      parsed.data.credential,
    ),
  );
  if (verification.status === "rejected") {
    return NextResponse.json({ error: verification.message, verification }, { status: 422 });
  }

  const now = new Date().toISOString();
  const admin = createSupabaseAdminClient();
  const { error } = await admin.from("user_opencode_provider_credentials").upsert(
    {
      encrypted_api_key: encryptSecretValue(parsed.data.credential),
      provider_id: providerId.value,
      updated_at: now,
      user_id: user.id,
    },
    { onConflict: "user_id,provider_id" },
  );

  if (error) {
    return serverFailure(
      "opencode-provider save",
      error,
      "Couldn’t confirm the provider key was saved. Refresh to check.",
    );
  }

  try {
    const providers = await listOpenCodeProviderCredentialMeta(admin, user.id);
    return NextResponse.json({
      checkedAt: new Date().toISOString(),
      providerId: providerId.value,
      providers,
      verification,
    });
  } catch (loadError) {
    return serverFailure(
      "opencode-provider read",
      loadError,
      "The provider key was saved, but Wallie couldn’t load it. Refresh the page.",
    );
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { providerId: rawProviderId } = await context.params;
  const providerId = parseOpenCodeProviderId(decodeURIComponent(rawProviderId));
  if (!providerId.ok) {
    return NextResponse.json({ error: providerId.error }, { status: 400 });
  }

  return removePersonalCredential(
    createSupabaseAdminClient(),
    user.id,
    { table: "user_opencode_provider_credentials", providerId: providerId.value },
    request,
  );
}
