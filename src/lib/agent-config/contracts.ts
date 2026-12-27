import { z } from "zod";

import { AGENT_MODEL_RECOMMENDATIONS } from "@/lib/agent-config/model-recommendations";
import type { AgentProvider } from "@/lib/sandbox/types";

export const ALLOWED_AGENT_CONFIG_KEYS = [
  "concurrency_limit",
  "stall_timeout_ms",
  "max_retries",
  "agent_provider",
  "agent_model",
  "agent_effort",
] as const;

export type AgentConfigKey = (typeof ALLOWED_AGENT_CONFIG_KEYS)[number];

export const AGENT_PROVIDERS = [
  "codex",
  "claude-code",
  "cursor",
  "opencode",
  "pi",
] as const satisfies readonly AgentProvider[];

export type { AgentProvider };

/**
 * The order provider pickers, tabs and editors list providers in. Validation
 * and error messages keep using `AGENT_PROVIDERS`.
 */
export const AGENT_PROVIDER_DISPLAY_ORDER = [
  "opencode",
  "codex",
  "claude-code",
  "cursor",
  "pi",
] as const satisfies readonly AgentProvider[];

/**
 * The provider a workspace with no saved `agent_provider` row runs. This is
 * the legacy meaning of a missing row; never change it, or such workspaces
 * would silently switch agents.
 */
export const UNSET_AGENT_PROVIDER_FALLBACK = "codex" satisfies AgentProvider;

/**
 * The provider new workspaces start with. `internal.seed_workspace_agent_config()`
 * writes it as an explicit `agent_provider` row when a workspace is inserted
 * (with no `agent_model`, so the workspace follows the model catalog).
 */
export const NEW_WORKSPACE_AGENT_PROVIDER = "opencode" satisfies AgentProvider;

/** Derived from `AGENT_MODEL_RECOMMENDATIONS` (`model-recommendations.ts`); edit models there. */
export const RECOMMENDED_AGENT_MODELS = {
  codex: AGENT_MODEL_RECOMMENDATIONS.codex.id,
  "claude-code": AGENT_MODEL_RECOMMENDATIONS["claude-code"].id,
  cursor: AGENT_MODEL_RECOMMENDATIONS.cursor.id,
  opencode: AGENT_MODEL_RECOMMENDATIONS.opencode.id,
  pi: AGENT_MODEL_RECOMMENDATIONS.pi.id,
} as const satisfies Record<AgentProvider, string>;

export const AGENT_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

export type AgentEffort = (typeof AGENT_EFFORT_LEVELS)[number];

export const RECOMMENDED_AGENT_EFFORT: AgentEffort = "xhigh";

const AGENT_PROVIDER_ALIASES: Record<string, AgentProvider> = {
  claude_code: "claude-code",
  "claude-code": "claude-code",
  codex: "codex",
  cursor: "cursor",
  opencode: "opencode",
  pi: "pi",
};

export function normalizeAgentProviderName(provider: string | undefined): AgentProvider | null {
  if (!provider || !Object.hasOwn(AGENT_PROVIDER_ALIASES, provider)) return null;
  return AGENT_PROVIDER_ALIASES[provider];
}

export function agentProviderSupportsEffort(provider: AgentProvider): boolean {
  return provider === "codex" || provider === "claude-code" || provider === "pi";
}

export const AGENT_CONFIG_LIMITS = {
  concurrency_limit: { min: 1, max: 20 },
  stall_timeout_ms: { min: 30_000, max: 1_800_000 },
  max_retries: { min: 0, max: 10 },
} as const;

/**
 * Concurrency limit the job claim applies to a workspace that has not saved
 * one. Both worker runtimes pass it to the claim RPC.
 */
export const DEFAULT_WORKSPACE_CONCURRENCY_LIMIT = 2;

const MS_PER_MINUTE = 60_000;

/**
 * The stall timeout is stored and validated in milliseconds (the API/DB
 * contract), but presented to users in minutes — raw values like 900000 are
 * hard to reason about. These limits and helpers bridge the two units at the UI
 * boundary; nothing past the UI ever sees minutes.
 */
export const STALL_TIMEOUT_MINUTE_LIMITS = {
  min: AGENT_CONFIG_LIMITS.stall_timeout_ms.min / MS_PER_MINUTE, // 0.5
  max: AGENT_CONFIG_LIMITS.stall_timeout_ms.max / MS_PER_MINUTE, // 30
} as const;

export function stallTimeoutMsToMinutes(ms: number): number {
  return ms / MS_PER_MINUTE;
}

export function stallTimeoutMinutesToMs(minutes: number): number {
  return Math.round(minutes * MS_PER_MINUTE);
}

/** Render a millisecond stall timeout as a minutes string for display (900000 → "15"). */
export function formatStallTimeoutMinutes(ms: number): string {
  return String(Number(stallTimeoutMsToMinutes(ms).toFixed(2)));
}

/**
 * Defaults for keys a workspace has not saved. `agent_provider` is the
 * unset-row fallback (not the new-workspace default), and `agent_model` is its
 * recommendation; use `getRecommendedAgentModel` for other providers.
 */
export const RECOMMENDED_AGENT_CONFIG_DEFAULTS = {
  agent_provider: UNSET_AGENT_PROVIDER_FALLBACK,
  agent_model: RECOMMENDED_AGENT_MODELS[UNSET_AGENT_PROVIDER_FALLBACK],
  agent_effort: RECOMMENDED_AGENT_EFFORT,
  concurrency_limit: DEFAULT_WORKSPACE_CONCURRENCY_LIMIT,
  max_retries: 3,
  stall_timeout_ms: 900_000,
} as const satisfies Record<AgentConfigKey, string | number>;

export function getRecommendedAgentModel(provider: AgentProvider): string {
  return RECOMMENDED_AGENT_MODELS[provider];
}

export function getRecommendedAgentConfigDefault(
  key: AgentConfigKey,
  provider: AgentProvider = UNSET_AGENT_PROVIDER_FALLBACK,
): string | number {
  return key === "agent_model"
    ? getRecommendedAgentModel(provider)
    : RECOMMENDED_AGENT_CONFIG_DEFAULTS[key];
}

/**
 * Model identifiers must match the prefix of a supported provider family.
 * This prevents typos (e.g. "lol") while keeping the field flexible enough
 * that a new model release like `claude-sonnet-4-7` works without a code
 * change. Runtime readiness still pairs the configured model family with the
 * selected provider before sessions can run.
 *
 * Lowercase-only: provider model IDs are always lowercase in practice, and
 * the matching DB CHECK uses case-sensitive `LIKE`. Rejecting uppercase here
 * keeps UI / API / DB validation aligned so a value can't pass the UI gate
 * and then fail the DB constraint with a 500.
 */
const CLAUDE_MODEL_PREFIX = "claude-";
const CODEX_MODEL_PREFIXES = ["gpt-", "o1", "o3", "o4"] as const;
const CURSOR_MODEL_PREFIXES = [
  "auto",
  "claude-",
  "composer-",
  "cursor-",
  "deepseek-",
  "gemini-",
  "gpt-",
  "grok-",
  "kimi-",
  "o1",
  "o3",
  "o4",
] as const;
const AGENT_MODEL_FAMILY_HINT = `${CLAUDE_MODEL_PREFIX}, ${CODEX_MODEL_PREFIXES.join(", ")}, composer-, auto, or a lowercase <provider-id>/<model-id> for OpenCode or Pi`;
const CLAUDE_EXTENDED_CONTEXT_SUFFIX = "[1m]";
const AGENT_MODEL_BODY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;

/** Reserved OpenCode Zen provider id. Custom provider credentials must not use this slug. */
export const OPENCODE_ZEN_PROVIDER_ID = "opencode";
/** Prefix of an OpenCode model id that names a provider-side moving alias. */
export const OPENCODE_MODEL_ALIAS_MARKER = "~";

const intInRange = (label: string, min: number, max: number) =>
  z
    .number({
      invalid_type_error: `${label} must be a number.`,
      required_error: `${label} is required.`,
    })
    .int(`${label} must be a whole number.`)
    .min(min, `${label} must be at least ${min}.`)
    .max(max, `${label} must be at most ${max}.`);

const concurrencyLimitSchema = intInRange(
  "Concurrency limit",
  AGENT_CONFIG_LIMITS.concurrency_limit.min,
  AGENT_CONFIG_LIMITS.concurrency_limit.max,
);

const stallTimeoutSchema = intInRange(
  "Stall timeout (ms)",
  AGENT_CONFIG_LIMITS.stall_timeout_ms.min,
  AGENT_CONFIG_LIMITS.stall_timeout_ms.max,
);

const maxRetriesSchema = intInRange(
  "Max retries",
  AGENT_CONFIG_LIMITS.max_retries.min,
  AGENT_CONFIG_LIMITS.max_retries.max,
);

const stallTimeoutMinutesSchema = z
  .number({
    invalid_type_error: "Stall timeout must be a number.",
    required_error: "Stall timeout is required.",
  })
  .min(
    STALL_TIMEOUT_MINUTE_LIMITS.min,
    `Stall timeout must be at least ${STALL_TIMEOUT_MINUTE_LIMITS.min} minutes.`,
  )
  .max(
    STALL_TIMEOUT_MINUTE_LIMITS.max,
    `Stall timeout must be at most ${STALL_TIMEOUT_MINUTE_LIMITS.max} minutes.`,
  );

/**
 * Validate a stall timeout entered in minutes (the UI unit) and return the value
 * in milliseconds (the stored contract). UI surfaces edit minutes; the API/DB
 * keep milliseconds, so this is the single conversion point on the write path.
 */
export function parseStallTimeoutMinutes(
  minutes: unknown,
): { ok: true; value: number } | { ok: false; error: string } {
  const result = stallTimeoutMinutesSchema.safeParse(minutes);
  if (result.success) {
    return { ok: true, value: stallTimeoutMinutesToMs(result.data) };
  }
  return { ok: false, error: result.error.issues[0]?.message ?? "Invalid value." };
}

const agentProviderSchema = z
  .string({ invalid_type_error: "Provider must be a string." })
  .trim()
  .transform((provider, ctx) => {
    const normalized = normalizeAgentProviderName(provider);
    if (normalized) return normalized;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Provider must be one of: ${AGENT_PROVIDERS.join(", ")}.`,
    });
    return z.NEVER;
  });

const agentModelSchema = z
  .string({ invalid_type_error: "Model must be a string." })
  .trim()
  .min(1, "Model is required.")
  .max(100, "Model must be 100 characters or fewer.")
  .refine(
    (model) => modelHasSupportedSyntax(model),
    "Model may only contain lowercase letters, numbers, dots, dashes, underscores, an OpenCode or Pi provider-id/model-id slash with an optional ~ alias marker, and an optional Claude [1m] suffix.",
  )
  .refine(
    (model) => modelMatchesAnyProvider(model),
    `Model must start with a known family prefix such as ${AGENT_MODEL_FAMILY_HINT}.`,
  );

const agentEffortSchema = z.enum(AGENT_EFFORT_LEVELS, {
  errorMap: () => ({
    message: `Effort must be one of: ${AGENT_EFFORT_LEVELS.join(", ")}.`,
  }),
});

function modelMatchesAnyProvider(model: string): boolean {
  const trimmed = model.trim();
  if (!modelHasSupportedSyntax(trimmed)) return false;
  if (parseOpenCodeModelId(trimmed)) return true;
  if (trimmed.startsWith(CLAUDE_MODEL_PREFIX)) return true;
  if (modelHasExtendedContextSuffix(trimmed)) return false;
  return CURSOR_MODEL_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * OpenCode model ids are `<provider-id>/<model-id>` where the provider id is
 * whatever the user configured in their opencode.json (e.g. `opencode-go`,
 * `openrouter`). OpenCode splits the reference at the first slash, so the
 * model-id remainder may itself contain slashes (e.g.
 * `openrouter/anthropic/claude-sonnet-4`); every segment just needs the same
 * lowercase slug syntax. OpenRouter names its moving aliases `~<author>/<model>`
 * (e.g. `openrouter/~deepseek/deepseek-flash-latest`), so the model id may open
 * with that one marker. Brackets stay Claude-only.
 */
export function parseOpenCodeModelId(
  model: string,
): { providerId: string; modelId: string } | null {
  const trimmed = model.trim();
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex <= 0) return null;
  const providerId = trimmed.slice(0, slashIndex);
  const modelId = trimmed.slice(slashIndex + 1);
  if (!AGENT_MODEL_BODY_PATTERN.test(providerId)) return null;
  const segments = (
    modelId.startsWith(OPENCODE_MODEL_ALIAS_MARKER) ? modelId.slice(1) : modelId
  ).split("/");
  if (segments.some((segment) => !AGENT_MODEL_BODY_PATTERN.test(segment))) {
    return null;
  }
  return { providerId, modelId };
}

/**
 * Validate a standalone OpenCode provider id (the segment before the first
 * slash in a model reference). Rejects the reserved Zen `opencode` prefix so
 * custom credentials cannot shadow the Zen key.
 */
export function parseOpenCodeProviderId(
  value: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: "Provider id must be a string." };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, error: "Provider id is required." };
  }
  if (trimmed === OPENCODE_ZEN_PROVIDER_ID) {
    return {
      ok: false,
      error: 'The reserved "opencode" provider uses the OpenCode Zen API key field.',
    };
  }
  if (!AGENT_MODEL_BODY_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error:
        "Provider id must be a lowercase slug of letters, numbers, dots, dashes, and underscores.",
    };
  }
  return { ok: true, value: trimmed };
}

function modelHasSupportedSyntax(model: string): boolean {
  const trimmed = model.trim();
  if (trimmed.includes("/")) return parseOpenCodeModelId(trimmed) !== null;
  if (trimmed.endsWith(CLAUDE_EXTENDED_CONTEXT_SUFFIX)) {
    const baseModel = trimmed.slice(0, -CLAUDE_EXTENDED_CONTEXT_SUFFIX.length);
    return baseModel.startsWith(CLAUDE_MODEL_PREFIX) && AGENT_MODEL_BODY_PATTERN.test(baseModel);
  }
  if (modelHasExtendedContextSuffix(trimmed)) return false;
  return AGENT_MODEL_BODY_PATTERN.test(trimmed);
}

function modelHasExtendedContextSuffix(model: string): boolean {
  return model.includes("[") || model.includes("]");
}

export const agentConfigValueSchemas = {
  concurrency_limit: concurrencyLimitSchema,
  stall_timeout_ms: stallTimeoutSchema,
  max_retries: maxRetriesSchema,
  agent_provider: agentProviderSchema,
  agent_model: agentModelSchema,
  agent_effort: agentEffortSchema,
} as const;

/**
 * Validate one (key, value) pair. Returns either the parsed value or the
 * first user-facing error message, so callers (UI + route handler) can share
 * the same wording.
 */
export function parseAgentConfigValue(
  key: AgentConfigKey,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const schema = agentConfigValueSchemas[key];
  const result = schema.safeParse(value);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return {
    ok: false,
    error: result.error.issues[0]?.message ?? "Invalid value.",
  };
}

export function isAgentConfigKey(value: unknown): value is AgentConfigKey {
  return (
    typeof value === "string" && (ALLOWED_AGENT_CONFIG_KEYS as readonly string[]).includes(value)
  );
}

export function isAgentEffort(value: unknown): value is AgentEffort {
  return typeof value === "string" && (AGENT_EFFORT_LEVELS as readonly string[]).includes(value);
}

/**
 * Some providers only accept a subset of model identifiers — Claude Code
 * expects `claude-*`, Codex expects OpenAI-family ids. Runtime readiness uses
 * this to surface a helpful inline warning before sessions run.
 */
export function modelMatchesProvider(provider: AgentProvider, model: string): boolean {
  const trimmed = model.trim();
  if (!trimmed) return false;
  if (!modelHasSupportedSyntax(trimmed)) return false;
  // Slashed provider/model references are an OpenCode and Pi concept — Codex
  // and Claude Code take bare model ids, so a slashed id must never pair with
  // them even when its first segment starts with a family prefix.
  if (provider !== "opencode" && provider !== "pi" && trimmed.includes("/")) return false;
  switch (provider) {
    case "claude-code":
      return trimmed.startsWith(CLAUDE_MODEL_PREFIX);
    case "codex":
      return (
        !modelHasExtendedContextSuffix(trimmed) &&
        CODEX_MODEL_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
      );
    case "cursor":
      return !modelHasExtendedContextSuffix(trimmed) && AGENT_MODEL_BODY_PATTERN.test(trimmed);
    case "opencode":
    case "pi":
      return parseOpenCodeModelId(trimmed) !== null;
  }
}
