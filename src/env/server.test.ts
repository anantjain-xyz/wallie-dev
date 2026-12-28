import { describe, expect, it } from "vitest";

import { dictationEnvSchema, parseServerEnv } from "@/env/server";
import { titleGenerationEnvSchema } from "@/env/title-generation";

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

  it("rejects 32-character human-typed phrases that are not hex or base64", () => {
    expect(() =>
      parseServerEnv({
        ...validEnv,
        WALLIE_ENCRYPTION_KEY: "this is my super secret pass!!!!",
      }),
    ).toThrow(/hex-encoded|base64-encoded/);
  });
});

describe("titleGenerationEnvSchema", () => {
  it("accepts optional title generation credentials and trims the model ID", () => {
    expect(
      titleGenerationEnvSchema.parse({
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
      expect(() => titleGenerationEnvSchema.parse({ WALLIE_TITLE_MODEL: model })).toThrow(
        "Use an explicit OpenRouter model ID.",
      );
    },
  );
});

describe("dictationEnvSchema", () => {
  it("accepts a supported dictation model and trims it", () => {
    expect(
      dictationEnvSchema.parse({
        OPENROUTER_API_KEY: "openrouter-key",
        WALLIE_TRANSCRIPTION_MODEL: " openai/whisper-1 ",
      }),
    ).toMatchObject({
      OPENROUTER_API_KEY: "openrouter-key",
      WALLIE_TRANSCRIPTION_MODEL: "openai/whisper-1",
    });
  });

  it.each(["openai/gpt-4o-mini-transcribe", "openai/gpt-4o-transcribe", "openai/gpt-transcribe"])(
    "accepts a supported OpenAI transcription model: %s",
    (model) => {
      expect(
        dictationEnvSchema.parse({ WALLIE_TRANSCRIPTION_MODEL: model }).WALLIE_TRANSCRIPTION_MODEL,
      ).toBe(model);
    },
  );

  it.each([
    "gpt-4o-mini-transcribe",
    "anthropic/claude-3",
    "openai/tts-1",
    "openai/gpt-4o-mini-transcribe-extra",
  ])("rejects unsupported dictation models: %s", (model) => {
    expect(() => dictationEnvSchema.parse({ WALLIE_TRANSCRIPTION_MODEL: model })).toThrow(
      /OpenAI-hosted OpenRouter transcription model/,
    );
  });
});
