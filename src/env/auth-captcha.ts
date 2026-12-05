import { z } from "zod";

// hCaptcha site key for the sign-in form. Public by design: the matching
// secret lives in Supabase Auth, which verifies each token.
export const authCaptchaEnvSchema = z.object({
  WALLIE_HCAPTCHA_SITE_KEY: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z.string().optional(),
  ),
});

type EnvInput = Record<string, string | undefined>;

/** Returns the sign-in CAPTCHA site key, or null when CAPTCHA is not configured. */
export function readAuthCaptchaSiteKey(input: EnvInput = process.env): string | null {
  const { WALLIE_HCAPTCHA_SITE_KEY } = authCaptchaEnvSchema.parse({
    WALLIE_HCAPTCHA_SITE_KEY: input.WALLIE_HCAPTCHA_SITE_KEY,
  });
  return WALLIE_HCAPTCHA_SITE_KEY ?? null;
}
