import { NextResponse } from "next/server";
import { z } from "zod";

import { checkProviderKey } from "@/lib/agent-credentials/provider-key-check";
import {
  toProviderKeyVerification,
  type ProviderKeyTarget,
} from "@/lib/agent-credentials/provider-key-check-contracts";
import { OPENCODE_ZEN_PROVIDER_ID, parseOpenCodeProviderId } from "@/lib/agent-config/contracts";
import {
  ClaudeCodeNotConnectedError,
  getClaudeCodeCredentialForUser,
} from "@/lib/claude-code/tokens";
import { CodexNotConnectedError, getCodexCredentialForUser } from "@/lib/codex/tokens";
import {
  getOpenCodeCredentialForUser,
  getOpenCodeProviderCredentialForUser,
  OpenCodeNotConnectedError,
} from "@/lib/opencode/tokens";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Re-run the live provider check for the signed-in user's own saved key
 * ("Test key"), without the key ever leaving the server. Mirrors the Linear
 * test-connection route: load the stored ciphertext, decrypt it here, verify,
 * and return only Wallie's own verdict. Personal credentials belong to the
 * user, not a workspace, so the session user is the only authority needed.
 */
const requestSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("claude-code") }),
  z.object({ provider: z.literal("codex") }),
  z.object({ provider: z.literal("opencode"), providerId: z.string().optional() }),
]);

type Loaded = { key: string; target: ProviderKeyTarget } | { error: string; status: number };

const NOT_SAVED = "No usable key is saved for this provider. Save one first.";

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
    return NextResponse.json({ error: "Choose a provider key to test." }, { status: 400 });
  }

  let loaded: Loaded;
  try {
    loaded = await loadSavedKey(parsed.data, user.id);
  } catch (error) {
    if (
      error instanceof ClaudeCodeNotConnectedError ||
      error instanceof CodexNotConnectedError ||
      error instanceof OpenCodeNotConnectedError
    ) {
      return NextResponse.json({ error: NOT_SAVED }, { status: 404 });
    }
    return NextResponse.json({ error: "Wallie couldn’t load the saved key." }, { status: 500 });
  }
  if ("error" in loaded) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }

  const verification = toProviderKeyVerification(await checkProviderKey(loaded.target, loaded.key));
  return NextResponse.json({ verification });
}

async function loadSavedKey(input: z.infer<typeof requestSchema>, userId: string): Promise<Loaded> {
  const admin = createSupabaseAdminClient();
  switch (input.provider) {
    case "claude-code": {
      const credential = await getClaudeCodeCredentialForUser(admin, userId);
      return { key: credential.secret, target: { kind: "anthropic_api_key" } };
    }
    case "codex": {
      const credential = await getCodexCredentialForUser(admin, userId);
      if (credential.type === "chatgpt_auth_json") {
        return {
          error: "ChatGPT sign-in is checked by ChatGPT itself; there is no key to test.",
          status: 400,
        };
      }
      return {
        key: credential.secret,
        target:
          credential.type === "platform_api_key"
            ? { kind: "openai_api_key" }
            : { kind: "codex_access_token" },
      };
    }
    case "opencode": {
      const rawProviderId = input.providerId ?? OPENCODE_ZEN_PROVIDER_ID;
      if (rawProviderId === OPENCODE_ZEN_PROVIDER_ID) {
        const credential = await getOpenCodeCredentialForUser(admin, userId);
        return { key: credential.secret, target: { kind: "opencode_zen_api_key" } };
      }
      const providerId = parseOpenCodeProviderId(rawProviderId);
      if (!providerId.ok) return { error: providerId.error, status: 400 };
      const credential = await getOpenCodeProviderCredentialForUser(
        admin,
        userId,
        providerId.value,
      );
      if (!credential) return { error: NOT_SAVED, status: 404 };
      return {
        key: credential.secret,
        target: { kind: "opencode_provider_api_key", providerId: providerId.value },
      };
    }
  }
}
