import "server-only";

import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function readRecoverySessionState(): Promise<"signed_in" | "signed_out" | "unknown"> {
  try {
    const user = await getSupabaseUserOrNull(await createSupabaseServerClient());
    return user ? "signed_in" : "signed_out";
  } catch {
    return "unknown";
  }
}
