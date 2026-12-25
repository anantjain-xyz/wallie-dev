import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { serverEnvSchema } from "@/env/server";
import { resolveSupabaseAdminConfig } from "@/lib/supabase/admin-config";
import { resolveSupabasePublicConfig } from "@/lib/supabase/config";

const own = [
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
];
const others = ["NEXT_PUBLIC_APP_URL", ...Object.keys(serverEnvSchema.shape)].filter(
  (name) => !own.includes(name),
);
const key = fc.stringMatching(/^[a-z0-9_]{1,24}$/);
const supabase = fc.record({
  publishableKey: key,
  secretKey: key,
  url: fc.oneof(fc.webUrl(), fc.constant("http://127.0.0.1:54321")),
});
/** Any other variable may be missing, blank, wrong or right. */
const rest = fc.dictionary(
  fc.constantFrom(...others),
  fc.oneof(fc.constantFrom("", " ", "nonsense", "https://wallie.dev", "true"), fc.string()),
  { maxKeys: 12 },
);

describe("Supabase configuration", () => {
  // Fix: 8f0dc9f7
  it("resolves the public URL and publishable key whatever any other variable holds, and only needs those two", () => {
    fc.assert(
      fc.property(supabase, rest, ({ publishableKey, url }, env) => {
        const input = {
          ...env,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKey,
          NEXT_PUBLIC_SUPABASE_URL: url,
        };
        expect(resolveSupabasePublicConfig(input)).toEqual({ publishableKey, url });
        for (const name of own.slice(0, 2))
          expect(() => resolveSupabasePublicConfig({ ...input, [name]: undefined })).toThrow(name);
      }),
    );
  });

  // Fix: dce4c09f (#1)
  it("resolves the admin URL and keys whatever any other variable holds, and only needs those three", () => {
    fc.assert(
      fc.property(supabase, rest, ({ publishableKey, secretKey, url }, env) => {
        const input = {
          ...env,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publishableKey,
          NEXT_PUBLIC_SUPABASE_URL: url,
          SUPABASE_SECRET_KEY: secretKey,
        };
        expect(resolveSupabaseAdminConfig(input)).toEqual({ publishableKey, secretKey, url });
        for (const name of own)
          expect(() => resolveSupabaseAdminConfig({ ...input, [name]: undefined })).toThrow(name);
      }),
    );
  });
});
