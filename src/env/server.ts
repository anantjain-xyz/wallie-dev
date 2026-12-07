import "server-only";

import { z } from "zod";

import {
  parseClientEnv,
  parseSupabasePublicEnv,
  supabasePublicEnvSchema,
  type ClientEnv,
} from "@/env/client";
import { authCaptchaEnvSchema } from "@/env/auth-captcha";
import { deployEnvSchema } from "@/env/deploy";
import { workerControlEnvSchema } from "@/env/worker";
import { factoryEventDispatchRelayEnvSchema, workerWakeEnvSchema } from "@/env/cloudflare";

const requiredEnvStringSchema = z.string().min(1);
const optionalEnvStringSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim().length === 0 ? undefined : value),
  requiredEnvStringSchema.optional(),
);

// Accepts hex with >=32 bytes (>=64 chars), or base64/base64url with >=32
// bytes encoded (>=43 chars). Rejects human-typed phrases that happen to be
// >=32 chars but contain whitespace, punctuation, or insufficient entropy
// shape. Generate via `openssl rand -hex 32` or `openssl rand -base64 32`.
const hexEncryptionKeyShape = /^[0-9a-fA-F]{64,}$/;
const base64EncryptionKeyShape = /^[A-Za-z0-9+/_-]{43,}={0,2}$/;
const encryptionKeyShapeMessage =
  "WALLIE_ENCRYPTION_KEY must be hex-encoded (>=64 chars) or base64-encoded (>=43 chars). Generate with `openssl rand -hex 32`.";

export const titleGenerationEnvSchema = z.object({
  OPENROUTER_API_KEY: optionalEnvStringSchema,
  WALLIE_TITLE_MODEL: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z
      .string()
      .regex(/^[^\s/]+\/[^\s]+$/, "Use an explicit OpenRouter model ID.")
      .optional(),
  ),
});

/** OpenAI-hosted Speech-to-Text models served through OpenRouter. */
export const dictationModels = [
  "openai/gpt-4o-mini-transcribe",
  "openai/gpt-4o-transcribe",
  "openai/gpt-transcribe",
  "openai/whisper-1",
] as const;
export const defaultDictationModel = "openai/gpt-4o-mini-transcribe";

export const dictationEnvSchema = z.object({
  OPENROUTER_API_KEY: optionalEnvStringSchema,
  WALLIE_TRANSCRIPTION_MODEL: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z
      .enum(dictationModels, {
        errorMap: () => ({ message: "Use an OpenAI-hosted OpenRouter transcription model." }),
      })
      .optional(),
  ),
});

const benchmarkReplayCliSchema = z
  .object({
    cliVersion: z
      .string()
      .max(64)
      .regex(/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/),
    cliDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export const benchmarkReplayImageProfileSchema = z
  .object({
    image: z
      .string()
      .max(300)
      .regex(/^vcr\.vercel\.com\/[A-Za-z0-9/_.-]+@sha256:[a-f0-9]{64}$/),
    codex: benchmarkReplayCliSchema,
    opencode: benchmarkReplayCliSchema,
  })
  .strict();

const benchmarkReplayImageProfileEnvSchema = optionalEnvStringSchema.transform((value, context) => {
  if (!value) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Set a valid benchmark replay image profile.",
    });
    return z.NEVER;
  }
  const profile = benchmarkReplayImageProfileSchema.safeParse(raw);
  if (profile.success) return profile.data;
  context.addIssue({
    code: z.ZodIssueCode.custom,
    message: "Pin a benchmark replay image and both CLI digests.",
  });
  return z.NEVER;
});

export const serverEnvSchema = z.object({
  ...workerWakeEnvSchema.shape,
  ...factoryEventDispatchRelayEnvSchema.shape,
  ...deployEnvSchema.shape,
  ...workerControlEnvSchema.shape,
  ...titleGenerationEnvSchema.shape,
  ...dictationEnvSchema.shape,
  ...authCaptchaEnvSchema.shape,
  GITHUB_APP_ID: optionalEnvStringSchema,
  GITHUB_APP_CLIENT_ID: optionalEnvStringSchema,
  GITHUB_APP_CLIENT_SECRET: optionalEnvStringSchema,
  GITHUB_APP_PRIVATE_KEY: optionalEnvStringSchema,
  GITHUB_WEBHOOK_SECRET: optionalEnvStringSchema,
  SLACK_APP_ID: optionalEnvStringSchema,
  SLACK_CLIENT_ID: optionalEnvStringSchema,
  SLACK_CLIENT_SECRET: optionalEnvStringSchema,
  SLACK_SIGNING_SECRET: optionalEnvStringSchema,
  SUPABASE_SECRET_KEY: requiredEnvStringSchema,
  WALLIE_BENCHMARK_LIVE_IMAGE_PROFILE: benchmarkReplayImageProfileEnvSchema,
  WALLIE_ENCRYPTION_KEY: z
    .string()
    .refine(
      (value) => hexEncryptionKeyShape.test(value) || base64EncryptionKeyShape.test(value),
      encryptionKeyShapeMessage,
    ),
  // Vercel Sandbox credentials for agent execution. All three required in
  // environments that don't run on Vercel infra (where OIDC is used instead).
  VERCEL_TOKEN: optionalEnvStringSchema,
  VERCEL_TEAM_ID: optionalEnvStringSchema,
  VERCEL_PROJECT_ID: optionalEnvStringSchema,
  // Optional operator override. Workspace settings choose the production provider.
  WALLIE_SANDBOX_IMPL: optionalEnvStringSchema,
  WALLIE_ENABLED_SANDBOX_PROVIDERS: optionalEnvStringSchema,
  WALLIE_DAYTONA_API_URL_ALLOWLIST: optionalEnvStringSchema,
  // Opt-in request loader timing logs for production canaries.
  WALLIE_TIMING_LOGS: optionalEnvStringSchema,
  // Optional JSONL path for those records. A write failure does not fail the request.
  WALLIE_TIMING_LOG_PATH: optionalEnvStringSchema,
});
type ServerOnlyEnv = z.infer<typeof serverEnvSchema>;
export type ServerEnv = ClientEnv & ServerOnlyEnv;
export const supabaseAdminEnvSchema = supabasePublicEnvSchema.extend({
  SUPABASE_SECRET_KEY: requiredEnvStringSchema,
});
export type SupabaseAdminEnv = z.infer<typeof supabaseAdminEnvSchema>;
type EnvInput = Record<string, string | undefined>;

export function parseSupabaseAdminEnv(input: EnvInput = process.env): SupabaseAdminEnv {
  const publicEnv = parseSupabasePublicEnv(input);

  return supabaseAdminEnvSchema.parse({
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_SUPABASE_URL: publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SECRET_KEY: input.SUPABASE_SECRET_KEY,
  });
}

export function parseServerEnv(input: EnvInput = process.env): ServerEnv {
  const clientEnv = parseClientEnv(input);
  const serverEnv = serverEnvSchema.parse({
    WALLIE_WORKER_WAKE_URL: input.WALLIE_WORKER_WAKE_URL,
    WALLIE_WORKER_WAKE_SECRET: input.WALLIE_WORKER_WAKE_SECRET,
    WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL: input.WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL,
    WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET: input.WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET,
    WALLIE_DEPLOY_ENV: input.WALLIE_DEPLOY_ENV,
    WORKER_CONTROL_SOCKET: input.WORKER_CONTROL_SOCKET,
    WALLIE_ORDERED_RUN_CAPTURE_ENABLED: input.WALLIE_ORDERED_RUN_CAPTURE_ENABLED,
    OPENROUTER_API_KEY: input.OPENROUTER_API_KEY,
    WALLIE_TITLE_MODEL: input.WALLIE_TITLE_MODEL,
    WALLIE_TRANSCRIPTION_MODEL: input.WALLIE_TRANSCRIPTION_MODEL,
    WALLIE_HCAPTCHA_SITE_KEY: input.WALLIE_HCAPTCHA_SITE_KEY,
    GITHUB_APP_ID: input.GITHUB_APP_ID,
    GITHUB_APP_CLIENT_ID: input.GITHUB_APP_CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: input.GITHUB_APP_CLIENT_SECRET,
    GITHUB_APP_PRIVATE_KEY: input.GITHUB_APP_PRIVATE_KEY,
    GITHUB_WEBHOOK_SECRET: input.GITHUB_WEBHOOK_SECRET,
    SLACK_APP_ID: input.SLACK_APP_ID,
    SLACK_CLIENT_ID: input.SLACK_CLIENT_ID,
    SLACK_CLIENT_SECRET: input.SLACK_CLIENT_SECRET,
    SLACK_SIGNING_SECRET: input.SLACK_SIGNING_SECRET,
    SUPABASE_SECRET_KEY: input.SUPABASE_SECRET_KEY,
    WALLIE_ENCRYPTION_KEY: input.WALLIE_ENCRYPTION_KEY,
    WALLIE_BENCHMARK_LIVE_IMAGE_PROFILE: input.WALLIE_BENCHMARK_LIVE_IMAGE_PROFILE,
    VERCEL_TOKEN: input.VERCEL_TOKEN,
    VERCEL_TEAM_ID: input.VERCEL_TEAM_ID,
    VERCEL_PROJECT_ID: input.VERCEL_PROJECT_ID,
    WALLIE_SANDBOX_IMPL: input.WALLIE_SANDBOX_IMPL,
    WALLIE_ENABLED_SANDBOX_PROVIDERS: input.WALLIE_ENABLED_SANDBOX_PROVIDERS,
    WALLIE_DAYTONA_API_URL_ALLOWLIST: input.WALLIE_DAYTONA_API_URL_ALLOWLIST,
    WALLIE_TIMING_LOGS: input.WALLIE_TIMING_LOGS,
    WALLIE_TIMING_LOG_PATH: input.WALLIE_TIMING_LOG_PATH,
  });

  return {
    ...clientEnv,
    ...serverEnv,
  };
}
