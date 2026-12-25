import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { githubInstallCookieOptions } from "./state";

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => undefined }));
afterEach(() => vi.unstubAllEnvs());

describe("the GitHub connection's OAuth state cookie", () => {
  // Fix: 124d6430 (#46)
  it("is Secure exactly when the app is served over HTTPS, whatever NODE_ENV is", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("production", "development", "test", "preview", "staging", undefined),
        fc.boolean(),
        fc.oneof(fc.domain(), fc.constantFrom("localhost", "127.0.0.1")),
        fc.option(fc.integer({ min: 1024, max: 65_535 }), { nil: undefined }),
        (mode, https, host, port) => {
          vi.stubEnv("NODE_ENV", mode);
          const origin = `${https ? "https" : "http"}://${host}${port ? `:${port}` : ""}`;
          expect(githubInstallCookieOptions(origin).secure).toBe(https);
        },
      ),
    );
  });
});
