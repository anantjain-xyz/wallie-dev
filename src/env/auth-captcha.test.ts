import { describe, expect, it } from "vitest";

import { readAuthCaptchaSiteKey } from "@/env/auth-captcha";

describe("readAuthCaptchaSiteKey", () => {
  it.each([undefined, "", "   "])("treats %j as CAPTCHA not configured", (value) => {
    expect(readAuthCaptchaSiteKey({ WALLIE_HCAPTCHA_SITE_KEY: value })).toBeNull();
  });

  it("reads the trimmed site key without any other settings", () => {
    expect(readAuthCaptchaSiteKey({ WALLIE_HCAPTCHA_SITE_KEY: " site-key " })).toBe("site-key");
  });
});
