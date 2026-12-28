import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

/** A Supabase client whose one channel records what a hook does with it. */
export function realtimeClient<Extra extends object>(extra?: Extra) {
  const channel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  const client = {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "session-token" } },
        error: null,
      }),
    },
    realtime: { setAuth: vi.fn().mockResolvedValue(undefined) },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(),
    ...extra,
  };
  return { client: client as unknown as SupabaseClient<Database>, calls: client, channel };
}
