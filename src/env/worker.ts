import { z } from "zod";

/** A variable left blank, as in a copied .env.example, means unset. */
export const blankAsUnset = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

/**
 * Ceiling for one attempt: the longest sandbox lifetime that E2B, Vercel and
 * Daytona all grant on a paid plan. The database enforces the same bound.
 */
export const MAX_WORKER_JOB_TIMEOUT_MS = 24 * 60 * 60_000;
/** Fits every supported sandbox plan, including the free ones. */
export const DEFAULT_WORKER_JOB_TIMEOUT_MS = 30 * 60_000;

export const workerJobTimeoutMsSchema = z.preprocess(
  blankAsUnset,
  z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_WORKER_JOB_TIMEOUT_MS)
    .default(DEFAULT_WORKER_JOB_TIMEOUT_MS),
);

/** Jobs one worker process runs at once; per-workspace limits still apply. */
const DEFAULT_WORKER_MAX_CONCURRENT_JOBS = 10;
/** One ceiling for the Node worker and the Cloudflare dispatcher. */
const MAX_WORKER_MAX_CONCURRENT_JOBS = 100;

/**
 * Shared by the Node worker and the Cloudflare dispatcher. Blank means unset;
 * any other invalid or out-of-range value fails startup instead of silently
 * running at the default or a clamped value.
 */
export const workerMaxConcurrentJobsSchema = z.preprocess(
  blankAsUnset,
  z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_WORKER_MAX_CONCURRENT_JOBS)
    .default(DEFAULT_WORKER_MAX_CONCURRENT_JOBS),
);

export const workerRunCaptureEnvSchema = z.object({
  WALLIE_ORDERED_RUN_CAPTURE_ENABLED: z.preprocess(
    blankAsUnset,
    z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
  ),
});

export const workerControlEnvSchema = workerRunCaptureEnvSchema.extend({
  WORKER_JOB_TIMEOUT_MS: workerJobTimeoutMsSchema,
  WORKER_MAX_CONCURRENT_JOBS: workerMaxConcurrentJobsSchema,
  WORKER_CONTROL_SOCKET: z.preprocess(
    blankAsUnset,
    z
      .string()
      .startsWith("/", "WORKER_CONTROL_SOCKET must be an absolute Unix socket path")
      .refine((value) => Buffer.byteLength(value) <= 100 && !value.includes("\0"), {
        message: "WORKER_CONTROL_SOCKET must contain at most 100 bytes and no NUL characters",
      })
      .optional(),
  ),
});

/**
 * The OpenRouter model a bot turn runs on when the bot's owner chose none
 * (`bots.model`, see docs/architecture/bots.md). It must support tool calling. The
 * default is the Claude Sonnet entry of the agent model catalog
 * (`src/lib/agent-config/model-catalog.ts`, as `openrouter/<id>`); the
 * workspace's own OpenRouter key pays for it.
 */
export const DEFAULT_BOT_MODEL = "anthropic/claude-sonnet-5.5";

/** Read by both worker runtimes. Blank means the default. */
export const botEnvSchema = z.object({
  WALLIE_BOT_MODEL: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z
      .string()
      .max(160)
      .regex(
        /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/,
        "Use an exact OpenRouter model ID (<author>/<model>) that supports tool calling.",
      )
      .default(DEFAULT_BOT_MODEL),
  ),
});
