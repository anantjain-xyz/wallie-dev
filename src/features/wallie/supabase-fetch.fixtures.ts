import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

/** A real Supabase client whose requests the test answers, so queries are checked as sent. */
export function supabaseAnswering(
  answer: (url: URL, init?: RequestInit) => Response | Promise<Response>,
) {
  return createClient<Database>("https://database.example.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) =>
        answer(new URL(input instanceof Request ? input.url : input), init),
    },
  });
}
