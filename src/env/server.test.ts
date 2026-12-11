import { describe, expect, it } from "vitest";

import { parseServerEnv } from "@/env/server";

const validEnv = {
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SECRET_KEY: "secret-key",
  WALLIE_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

describe("parseServerEnv", () => {
  it("accepts the scaffolded required environment variables", () => {
    expect(parseServerEnv(validEnv)).toMatchObject(validEnv);
  });

  it.each(["production", "preview", "development"])(
    "accepts an explicit deployment environment: %s",
    (environment) => {
      expect(
        parseServerEnv({ ...validEnv, WALLIE_DEPLOY_ENV: environment }).WALLIE_DEPLOY_ENV,
      ).toBe(environment);
    },
  );

  it.each([undefined, "", "   "])("allows an unset deployment environment: %j", (value) => {
    expect(
      parseServerEnv({ ...validEnv, WALLIE_DEPLOY_ENV: value }).WALLIE_DEPLOY_ENV,
    ).toBeUndefined();
  });

  it("rejects an invalid deployment environment", () => {
    expect(() => parseServerEnv({ ...validEnv, WALLIE_DEPLOY_ENV: "prod" })).toThrow(
      "WALLIE_DEPLOY_ENV",
    );
  });

  it("treats blank optional integration env values as missing", () => {
    const parsed = parseServerEnv({
      ...validEnv,
      GITHUB_APP_ID: "",
      GITHUB_APP_CLIENT_ID: "",
      GITHUB_APP_CLIENT_SECRET: "   ",
      GITHUB_APP_PRIVATE_KEY: "",
      GITHUB_WEBHOOK_SECRET: "",
      OPENROUTER_API_KEY: "   ",
      WALLIE_TITLE_MODEL: "",
    });

    expect(parsed.GITHUB_APP_ID).toBeUndefined();
    expect(parsed.GITHUB_APP_CLIENT_ID).toBeUndefined();
    expect(parsed.GITHUB_APP_CLIENT_SECRET).toBeUndefined();
    expect(parsed.GITHUB_APP_PRIVATE_KEY).toBeUndefined();
    expect(parsed.GITHUB_WEBHOOK_SECRET).toBeUndefined();
    expect(parsed.OPENROUTER_API_KEY).toBeUndefined();
    expect(parsed.WALLIE_TITLE_MODEL).toBeUndefined();
  });

  it("accepts optional title generation credentials and trims the model ID", () => {
    expect(
      parseServerEnv({
        ...validEnv,
        OPENROUTER_API_KEY: "openrouter-key",
        WALLIE_TITLE_MODEL: " provider/fast-model ",
      }),
    ).toMatchObject({
      OPENROUTER_API_KEY: "openrouter-key",
      WALLIE_TITLE_MODEL: "provider/fast-model",
    });
  });

  it.each(["fast-model", "/fast-model", "provider/", "provider/fast model"])(
    "rejects a title model without an explicit provider/model ID: %s",
    (model) => {
      expect(() => parseServerEnv({ ...validEnv, WALLIE_TITLE_MODEL: model })).toThrow(
        "Use an explicit OpenRouter model ID.",
      );
    },
  );

  it("accepts a supported dictation model and trims it", () => {
    expect(
      parseServerEnv({
        ...validEnv,
        OPENROUTER_API_KEY: "openrouter-key",
        WALLIE_TRANSCRIPTION_MODEL: " openai/whisper-1 ",
      }),
    ).toMatchObject({
      OPENROUTER_API_KEY: "openrouter-key",
      WALLIE_TRANSCRIPTION_MODEL: "openai/whisper-1",
    });
  });

  it("treats a blank dictation model as unset so the default applies", () => {
    expect(
      parseServerEnv({ ...validEnv, WALLIE_TRANSCRIPTION_MODEL: "   " }).WALLIE_TRANSCRIPTION_MODEL,
    ).toBeUndefined();
  });

  it.each([
    "openai/gpt-4o-mini-transcribe",
    "openai/gpt-4o-transcribe",
    "openai/gpt-transcribe",
    "openai/whisper-1",
  ])("accepts a supported OpenAI transcription model: %s", (model) => {
    expect(
      parseServerEnv({ ...validEnv, WALLIE_TRANSCRIPTION_MODEL: model }).WALLIE_TRANSCRIPTION_MODEL,
    ).toBe(model);
  });

  it.each([
    "gpt-4o-mini-transcribe",
    "anthropic/claude-3",
    "openai/tts-1",
    "openai/gpt-4o-mini-transcribe-extra",
  ])("rejects unsupported dictation models: %s", (model) => {
    expect(() => parseServerEnv({ ...validEnv, WALLIE_TRANSCRIPTION_MODEL: model })).toThrow(
      /OpenAI-hosted OpenRouter transcription model/,
    );
  });

  it("rejects short encryption keys", () => {
    expect(() =>
      parseServerEnv({
        ...validEnv,
        WALLIE_ENCRYPTION_KEY: "short",
      }),
    ).toThrow();
  });

  it("rejects 32-character human-typed phrases that are not hex or base64", () => {
    expect(() =>
      parseServerEnv({
        ...validEnv,
        WALLIE_ENCRYPTION_KEY: "this is my super secret pass!!!!",
      }),
    ).toThrow(/hex-encoded|base64-encoded/);
  });

  it("rejects 32-hex-char keys (only 16 bytes of entropy)", () => {
    expect(() =>
      parseServerEnv({
        ...validEnv,
        WALLIE_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
      }),
    ).toThrow();
  });

  it("accepts a base64-encoded 32-byte key", () => {
    expect(
      parseServerEnv({
        ...validEnv,
        WALLIE_ENCRYPTION_KEY: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      }).WALLIE_ENCRYPTION_KEY,
    ).toBe("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=");
  });
});
