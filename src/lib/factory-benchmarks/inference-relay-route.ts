import "server-only";

import { defineSandboxProxy } from "@vercel/sandbox";

import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import type { BenchmarkInferenceProviderId } from "./inference-providers";
import { createBenchmarkInferenceRelayStore, relayBenchmarkInference } from "./inference-relay";

/**
 * The POST handler of one provider's relay route. The sandbox proxy forwards
 * the provider's host to this route; it relays only that provider's URLs.
 */
export function benchmarkInferenceRelayHandler(providerId: BenchmarkInferenceProviderId) {
  return async function POST(request: Request) {
    const proxy = defineSandboxProxy(
      (forwarded, identity) =>
        relayBenchmarkInference(forwarded, identity, {
          store: createBenchmarkInferenceRelayStore(createSupabaseAdminClient()),
          providerId,
          signal: request.signal,
        }),
      () => new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } }),
    );
    try {
      return await proxy(request);
    } catch {
      return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  };
}
