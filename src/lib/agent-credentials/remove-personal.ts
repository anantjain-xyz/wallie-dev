import "server-only";

import { z } from "zod";

import type { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Slot =
  | {
      table:
        | "user_claude_code_credentials"
        | "user_codex_credentials"
        | "user_cursor_credentials"
        | "user_opencode_credentials";
    }
  | { table: "user_opencode_provider_credentials"; providerId: string };

const generationSchema = z.string().uuid();

export function codexCredentialTag(row: {
  credential_generation: string;
  credential_version: number;
}) {
  return `${row.credential_generation}.${row.credential_version}`;
}

export async function removePersonalCredential(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  userId: string,
  slot: Slot,
  request: Request,
) {
  const ifMatch = request.headers.get("if-match");
  if (ifMatch === null) {
    return Response.json(
      { error: "Check the saved credential before removing it." },
      { status: 428 },
    );
  }
  const [, rawGeneration, rawVersion] = ifMatch.match(/^"([^".]+)(?:\.([1-9]\d{0,9}))?"$/) ?? [];
  const expected = generationSchema.safeParse(rawGeneration);
  const version = rawVersion ? Number(rawVersion) : null;
  if (
    !expected.success ||
    (slot.table === "user_codex_credentials"
      ? version === null || version > 2_147_483_647
      : version !== null)
  ) {
    return Response.json({ error: "Invalid credential version." }, { status: 400 });
  }

  const deletion =
    slot.table === "user_opencode_provider_credentials"
      ? admin.from(slot.table).delete().eq("user_id", userId).eq("provider_id", slot.providerId)
      : slot.table === "user_codex_credentials" && version !== null
        ? admin.from(slot.table).delete().eq("user_id", userId).eq("credential_version", version)
        : admin.from(slot.table).delete().eq("user_id", userId);

  const { data, error } = await deletion
    .eq("credential_generation", expected.data)
    .select("user_id")
    .maybeSingle();
  if (error) return Response.json({ error: "Could not remove credential." }, { status: 500 });
  if (!data) return Response.json({ error: "Saved credential changed." }, { status: 412 });

  return new Response(null, { status: 204 });
}
