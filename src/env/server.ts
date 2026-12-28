import "server-only";

import { z } from "zod";

import { parseClientEnv, supabasePublicEnvSchema, type ClientEnv } from "@/env/client";
import { encryptionKeyShapeMessage, isEncryptionKey } from "@/env/encryption-key";
import { blankAsUnset } from "@/env/worker";

const requiredEnvStringSchema = z.string().min(1);
const optionalEnvStringSchema = z.preprocess(blankAsUnset, requiredEnvStringSchema.optional());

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

/**
 * What GitHub, Slack and benchmark routes read. A feature with its own schema
 * (worker, dictation, session titles, deployment) parses only that one.
 */
export const serverEnvSchema = z.object({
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
  WALLIE_ENCRYPTION_KEY: z.string().refine(isEncryptionKey, encryptionKeyShapeMessage),
  // Operator and helper sandboxes only; session sandboxes use the workspace connection.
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
  return supabaseAdminEnvSchema.parse(input);
}

export function parseServerEnv(input: EnvInput = process.env): ServerEnv {
  const clientEnv = parseClientEnv(input);
  return {
    ...clientEnv,
    ...serverEnvSchema.parse(input),
  };
}
