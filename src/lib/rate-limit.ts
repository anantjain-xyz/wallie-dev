import "server-only";

import { NextResponse } from "next/server";

export type RateLimitScope = keyof typeof RATE_LIMITS;

export type RateLimitConfig = {
  /** Sliding window length in milliseconds. */
  windowMs: number;
  /** Maximum number of requests permitted within the window. */
  max: number;
};

export type RateLimitResult = {
  success: boolean;
  /** Configured cap for this bucket. */
  limit: number;
  /** Remaining capacity after this request (0 when exceeded). */
  remaining: number;
  /** Unix epoch milliseconds at which the oldest counted request falls out of the window. */
  resetMs: number;
  /** Seconds until the caller may retry — 0 when allowed. */
  retryAfterSeconds: number;
};

/**
 * Per-route caps. Surfaced to the workspace settings UI via {@link describeRateLimits}.
 *
 * These are intentionally conservative defaults sized so a single client cannot
 * burn meaningful sandbox/LLM spend before a human notices, while staying well
 * above normal interactive use.
 */
export const RATE_LIMITS = {
  /** POST /api/agent-runs/:id/retry — sandbox spawn. */
  agentRuns: { windowMs: 60_000, max: 10 },
  /** POST /api/workspaces/:id/factories/:factoryId/improvement-proposals — compile or revise. */
  improvementProposals: { windowMs: 60_000, max: 10 },
  /**
   * POST /api/bots/:id/messages and POST /api/bots/:id/turns/:turnId/retry —
   * each queues a model turn the workspace pays for, so they share one budget.
   */
  botMessages: { windowMs: 60_000, max: 20 },
  /**
   * POST /api/bots/:id/turns/:turnId/stop — stops a reply. Stopping costs
   * nothing, so it has its own bucket and never uses up the message budget.
   */
  botStops: { windowMs: 60_000, max: 30 },
  /** POST and DELETE /api/bots/:id/images — uploads and removes images for a message. */
  botImages: { windowMs: 60_000, max: 30 },
  /** GET and PUT /api/bots/:id/settings — reads usage, saves instructions. */
  botSettings: { windowMs: 60_000, max: 30 },
  /** POST /api/bots/:id/cards/:messageId/resolution — records how a card ended. */
  botCards: { windowMs: 60_000, max: 30 },
  /** POST /api/bots/:id/read — moves the owner's read marker forward. */
  botReads: { windowMs: 60_000, max: 60 },
  /** GET /api/bots/:id/notes and DELETE /api/bots/:id/notes/:noteId — the bot's memory. */
  botNotes: { windowMs: 60_000, max: 30 },
  /** GET and DELETE /api/bots/:id/summary — the bot's thread summary. */
  botSummary: { windowMs: 60_000, max: 30 },
  /**
   * GET and POST /api/bots, PATCH /api/bots/:id, POST and DELETE
   * /api/bots/:id/archive — lists, creates, renames, archives and unarchives
   * the member's own bots.
   */
  botManagement: { windowMs: 60_000, max: 30 },
  /** GET and PUT /api/workspaces/:id/bot-spend — bot spending limits and the owners' spend view. */
  workspaceBotSpend: { windowMs: 60_000, max: 30 },
  /** GET and PUT /api/workspaces/:id/bot-model — the workspace's default bot model. */
  workspaceBotModel: { windowMs: 60_000, max: 30 },
  /** POST /api/workspaces/:id/maintenance/tick — manual worker recovery. */
  maintenance: { windowMs: 60_000, max: 3 },
  /** POST /api/sessions/:id/phase-action — approve/reject. */
  phaseAction: { windowMs: 60_000, max: 30 },
  /**
   * POST /api/sessions — each new session enqueues an agent job that spends
   * sandbox time and model budget. Only the New session dialog and bot cards
   * call this route, one session per click; the factory API and MCP create
   * sessions through their own routes and are not counted here.
   */
  sessionCreate: { windowMs: 60_000, max: 10 },
  /** POST /api/workspaces/:id/dictation/transcribe — speech-to-text. */
  dictation: { windowMs: 60_000, max: 20 },
  /** POST /api/workspaces/:id/session-attachments — private image storage. */
  sessionAttachments: { windowMs: 60_000, max: 10 },
  /** POST /api/workspaces/:id/invitations and resend — email delivery. */
  workspaceInvites: { windowMs: 60_000, max: 10 },
} as const satisfies Record<string, RateLimitConfig>;

export type RateLimiter = {
  check(scope: RateLimitScope, key: string): Promise<RateLimitResult>;
};

// ---------------------------------------------------------------------------
// In-memory sliding-window limiter. Production on Vercel runs across many
// isolated instances, so each instance keeps its own bucket — the effective
// cap is `max × instance_count`. Acceptable for the small caps we set here;
// revisit if we ever need precise global limits.
// ---------------------------------------------------------------------------

type MemoryBucket = number[];

const memoryBuckets = new Map<string, MemoryBucket>();

function memoryCheck(scope: RateLimitScope, key: string): RateLimitResult {
  const config = RATE_LIMITS[scope];
  const now = Date.now();
  const cutoff = now - config.windowMs;
  const fullKey = `${scope}:${key}`;
  const previous = memoryBuckets.get(fullKey) ?? [];
  const live = previous.filter((ts) => ts > cutoff);

  if (live.length >= config.max) {
    memoryBuckets.set(fullKey, live);
    const oldest = live[0] ?? now;
    const resetMs = oldest + config.windowMs;
    return {
      success: false,
      limit: config.max,
      remaining: 0,
      resetMs,
      retryAfterSeconds: Math.max(1, Math.ceil((resetMs - now) / 1000)),
    };
  }

  live.push(now);
  memoryBuckets.set(fullKey, live);
  return {
    success: true,
    limit: config.max,
    remaining: config.max - live.length,
    resetMs: now + config.windowMs,
    retryAfterSeconds: 0,
  };
}

const memoryLimiter: RateLimiter = {
  check: async (scope, key) => memoryCheck(scope, key),
};

/** Test-only: drop all in-memory rate-limit state. */
export function clearRateLimitsForTesting() {
  memoryBuckets.clear();
}

/** Check the configured limit for a scope/key. */
export async function checkRateLimit(scope: RateLimitScope, key: string): Promise<RateLimitResult> {
  return memoryLimiter.check(scope, key);
}

/** Build the standard X-RateLimit-* + Retry-After header bag for a result. */
export function buildRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetMs / 1000)),
  };
  if (!result.success) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return headers;
}

/**
 * Convenience helper for HTTP route handlers: enforce a single bucket and, if
 * exceeded, return a fully-formed 429 NextResponse the caller can return
 * directly. The success branch returns a null response so callers can short
 * circuit with `if (gated.response) return gated.response`.
 */
export async function enforceRateLimit(
  scope: RateLimitScope,
  key: string,
): Promise<{ result: RateLimitResult; response: NextResponse | null }> {
  const result = await checkRateLimit(scope, key);
  if (result.success) {
    return { result, response: null };
  }
  const response = NextResponse.json(
    {
      error: "Rate limit exceeded. Please retry later.",
      retryAfterSeconds: result.retryAfterSeconds,
    },
    {
      headers: buildRateLimitHeaders(result),
      status: 429,
    },
  );
  return { result, response };
}

/** Read-only summary of the configured caps for display in the settings UI. */
export function describeRateLimits(): Array<{
  endpoint: string;
  scope: RateLimitScope;
  description: string;
  windowMs: number;
  max: number;
}> {
  return [
    {
      endpoint: "POST /api/agent-runs/:id/retry",
      scope: "agentRuns",
      description: "Per workspace member — caps sandbox spawns.",
      ...RATE_LIMITS.agentRuns,
    },
    {
      endpoint: "POST /api/workspaces/:id/factories/:factoryId/improvement-proposals",
      scope: "improvementProposals",
      description: "Per workspace member — caps proposal compilation requests.",
      ...RATE_LIMITS.improvementProposals,
    },
    {
      endpoint: "POST /api/bots/:id/messages, POST /api/bots/:id/turns/:turnId/retry",
      scope: "botMessages",
      description:
        "Per signed-in user — one budget for messages to their bots and Try again, each of which queues a model turn.",
      ...RATE_LIMITS.botMessages,
    },
    {
      endpoint: "POST /api/bots/:id/images, DELETE /api/bots/:id/images/:imageId",
      scope: "botImages",
      description:
        "Per signed-in user — caps uploading and removing images for messages to their bots.",
      ...RATE_LIMITS.botImages,
    },
    {
      endpoint: "POST /api/bots/:id/turns/:turnId/stop",
      scope: "botStops",
      description:
        "Per signed-in user — caps stopping their bots' replies; separate from the message budget.",
      ...RATE_LIMITS.botStops,
    },
    {
      endpoint: "GET, PUT /api/bots/:id/settings",
      scope: "botSettings",
      description: "Per signed-in user — caps reading bot usage and saving bot instructions.",
      ...RATE_LIMITS.botSettings,
    },
    {
      endpoint: "POST /api/bots/:id/cards/:messageId/resolution",
      scope: "botCards",
      description: "Per signed-in user — caps recording how bot action cards ended.",
      ...RATE_LIMITS.botCards,
    },
    {
      endpoint: "POST /api/bots/:id/read",
      scope: "botReads",
      description: "Per signed-in user — caps marking their bot conversations read.",
      ...RATE_LIMITS.botReads,
    },
    {
      endpoint: "GET /api/bots/:id/notes, DELETE /api/bots/:id/notes/:noteId",
      scope: "botNotes",
      description: "Per signed-in user — caps reading and deleting their bots' notes.",
      ...RATE_LIMITS.botNotes,
    },
    {
      endpoint: "GET, DELETE /api/bots/:id/summary",
      scope: "botSummary",
      description: "Per signed-in user — caps reading and clearing their bots' thread summaries.",
      ...RATE_LIMITS.botSummary,
    },
    {
      endpoint: "GET, POST /api/bots, PATCH /api/bots/:id, POST, DELETE /api/bots/:id/archive",
      scope: "botManagement",
      description:
        "Per signed-in user — caps listing, creating, renaming, archiving and unarchiving their bots.",
      ...RATE_LIMITS.botManagement,
    },
    {
      endpoint: "GET, PUT /api/workspaces/:id/bot-spend",
      scope: "workspaceBotSpend",
      description:
        "Per signed-in user — caps reading bot spending limits and spend, and saving the limits.",
      ...RATE_LIMITS.workspaceBotSpend,
    },
    {
      endpoint: "GET, PUT /api/workspaces/:id/bot-model",
      scope: "workspaceBotModel",
      description:
        "Per signed-in user — caps reading and saving the workspace's default bot model.",
      ...RATE_LIMITS.workspaceBotModel,
    },
    {
      endpoint: "POST /api/workspaces/:id/maintenance/tick",
      scope: "maintenance",
      description: "Per workspace member — caps manual worker recovery.",
      ...RATE_LIMITS.maintenance,
    },
    {
      endpoint: "POST /api/sessions/:id/phase-action",
      scope: "phaseAction",
      description: "Per workspace member — caps approve/reject churn.",
      ...RATE_LIMITS.phaseAction,
    },
    {
      endpoint: "POST /api/sessions",
      scope: "sessionCreate",
      description: "Per workspace member — caps new sessions, each of which queues an agent job.",
      ...RATE_LIMITS.sessionCreate,
    },
    {
      endpoint: "POST /api/workspaces/:id/dictation/transcribe",
      scope: "dictation",
      description: "Per workspace member — caps speech-to-text requests.",
      ...RATE_LIMITS.dictation,
    },
    {
      endpoint: "POST /api/workspaces/:id/session-attachments",
      scope: "sessionAttachments",
      description: "Per workspace member — caps private image storage writes.",
      ...RATE_LIMITS.sessionAttachments,
    },
    {
      endpoint: "POST /api/workspaces/:id/invitations",
      scope: "workspaceInvites",
      description: "Per workspace manager — caps invitation emails.",
      ...RATE_LIMITS.workspaceInvites,
    },
  ];
}
