import { timingSafeEqual } from "node:crypto";

import { factoryEventDispatchRelayEnvSchema } from "@/env/cloudflare";
import { drainFactoryEventDeliveries } from "@/lib/factory-event-subscriptions/dispatch";
import { readBoundedRequestBytes } from "@/lib/http/bounded-json-body";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 60;

function relayResponse(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

async function hasEmptyBody(request: Request) {
  if (request.headers.has("Transfer-Encoding")) return false;
  // Next's Node adapter can provide an empty stream even for a bodyless POST.
  return !request.body || (await readBoundedRequestBytes(request, 0)).ok;
}

export async function POST(request: Request) {
  const secret = factoryEventDispatchRelayEnvSchema
    .pick({ WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET: true })
    .safeParse(process.env);
  const relaySecret = secret.success
    ? secret.data.WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET
    : null;
  if (!relaySecret) return relayResponse(404);

  const supplied = Buffer.from(request.headers.get("Authorization") ?? "");
  const expected = Buffer.from(`Bearer ${relaySecret}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return relayResponse(401);
  }
  if (request.url.includes("?") || !(await hasEmptyBody(request))) return relayResponse(400);

  try {
    await drainFactoryEventDeliveries(createSupabaseAdminClient());
    return relayResponse(204);
  } catch {
    console.warn("[factory-event-dispatch] relay batch will resume on maintenance");
    return relayResponse(503);
  }
}
