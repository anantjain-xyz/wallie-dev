import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CODEX_CREDENTIAL_TYPES, mapCodexCredentialConnectionStatus } from "@/lib/codex/contracts";

afterEach(() => {
  vi.useRealTimers();
});

describe("the connection status of a saved Codex credential", () => {
  // Fix: 463233cf (#108)
  it("is connected exactly when it is unexpired and needs no reconnect", () => {
    vi.useFakeTimers();
    const now = fc.integer({ max: Date.UTC(2100, 0), min: Date.UTC(2020, 0) });
    // Milliseconds from now to the expiry; null is a credential that never expires.
    const lifetime = fc.option(
      fc.oneof(
        fc.constantFrom(-1, 0, 1),
        fc.integer({ max: 10_000, min: -10_000 }),
        fc.integer({ max: 5e11, min: -5e11 }),
      ),
    );
    const timestamp = fc.constantFrom("Z", "+00:00");
    fc.assert(
      fc.property(
        now,
        lifetime,
        timestamp,
        fc.constantFrom(...CODEX_CREDENTIAL_TYPES),
        fc.boolean(),
        (nowMs, lifetimeMs, zone, credentialType, reconnect) => {
          vi.setSystemTime(nowMs);
          const status = mapCodexCredentialConnectionStatus({
            access_token_expires_at:
              lifetimeMs === null
                ? null
                : new Date(nowMs + lifetimeMs).toISOString().replace("Z", zone),
            account_email: null,
            auth_cache_last_refresh: null,
            auth_reconnect_reason: null,
            auth_reconnect_required: reconnect,
            credential_type: credentialType,
            updated_at: new Date(nowMs).toISOString(),
          });
          const expired = lifetimeMs !== null && lifetimeMs <= 0;
          // Only a ChatGPT sign-in can be asked to reconnect.
          const mustReconnect = reconnect && credentialType === "chatgpt_auth_json";
          expect(status).toMatchObject({
            connected: !expired && !mustReconnect,
            expired,
            reconnectRequired: mustReconnect,
          });
        },
      ),
      { numRuns: 500 },
    );
  });
});
