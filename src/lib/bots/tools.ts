import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/supabase/database.types";

import { BOT_TURN_LIMITS } from "./contracts";
import type { BotToolCall, BotToolDefinition } from "./openrouter";

type Admin = SupabaseClient<Database>;

export type BotTurnFence = { turnId: string; attemptId: string; leaseId: string };

const sessionStatuses = [
  "in_progress",
  "awaiting_review",
  "approved",
  "rejected",
  "failed",
] as const;

/** The read tools of this version. Each reads as the bot's owner. */
export const BOT_TOOL_DEFINITIONS: readonly BotToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "list_sessions",
      description:
        "List the member's Wallie sessions, most recently updated first. Archived sessions are left out unless include_archived is true. Returns at most `limit` sessions and has_more.",
      parameters: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: [...sessionStatuses],
            description:
              "Only sessions in this state. awaiting_review: an artifact waits for approval. failed: the latest run errored.",
          },
          search: {
            type: "string",
            maxLength: 200,
            description:
              "Words from the title, prompt or Linear issue id, or a session number such as #12.",
          },
          factory: {
            type: "string",
            maxLength: 60,
            description: "Only sessions of the factory with this slug.",
          },
          include_archived: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 10." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_session",
      description:
        "Read one session: its state, current stage, review state, latest run, pull requests, Linear issue and the start of its prompt. Name it by number (preferred) or id.",
      parameters: {
        type: "object",
        properties: {
          number: { type: "integer", minimum: 1, description: "The session number, as in #12." },
          session_id: { type: "string", description: "The session id (UUID)." },
        },
        additionalProperties: false,
      },
    },
  },
];

const listArguments = z
  .object({
    status: z.enum(sessionStatuses).optional(),
    search: z.string().max(200).optional(),
    factory: z.string().max(60).optional(),
    include_archived: z.boolean().optional(),
    limit: z.number().int().min(1).max(25).optional(),
  })
  .strict();
const getArguments = z
  .object({
    number: z.number().int().min(1).max(2_147_483_647).optional(),
    session_id: z.string().uuid().optional(),
  })
  .strict()
  .refine((value) => (value.number === undefined) !== (value.session_id === undefined), {
    message: "Give exactly one of number or session_id.",
  });

export type BotToolOutcome =
  | {
      kind: "result";
      status: "succeeded" | "failed";
      /** JSON for the model, at most maxToolResultChars characters. */
      content: string;
      /** Shown in the log: no tool output, only what was asked. */
      summary: string;
      arguments: Record<string, string | number | boolean>;
      errorCode?: "invalid_arguments" | "unknown_tool" | "not_found" | "unavailable";
    }
  | { kind: "stop"; reason: "lease_lost" | "authorization_revoked" };

function failure(
  code: NonNullable<Extract<BotToolOutcome, { kind: "result" }>["errorCode"]>,
  summary: string,
  args: Record<string, string | number | boolean> = {},
  message?: string,
): BotToolOutcome {
  return {
    kind: "result",
    status: "failed",
    content: JSON.stringify({ error: code, ...(message ? { message } : {}) }),
    summary,
    arguments: args,
    errorCode: code,
  };
}

/** Fits a list result by dropping trailing sessions, a session by shortening its prompt excerpt. */
function boundedJson(data: unknown): string {
  const limit = BOT_TURN_LIMITS.maxToolResultChars;
  let text = JSON.stringify(data);
  if (text.length <= limit) return text;
  if (
    data &&
    typeof data === "object" &&
    Array.isArray((data as { sessions?: unknown }).sessions)
  ) {
    const sessions = [...(data as { sessions: unknown[] }).sessions];
    while (sessions.length > 0 && text.length > limit) {
      sessions.pop();
      text = JSON.stringify({ sessions, has_more: true, truncated: true });
    }
    return text;
  }
  if (
    data &&
    typeof data === "object" &&
    typeof (data as { prompt_excerpt?: unknown }).prompt_excerpt === "string"
  ) {
    const record = data as { prompt_excerpt: string };
    const overflow = text.length - limit + 32;
    text = JSON.stringify({
      ...record,
      prompt_excerpt: record.prompt_excerpt.slice(
        0,
        Math.max(0, record.prompt_excerpt.length - overflow),
      ),
      truncated: true,
    });
    if (text.length <= limit) return text;
  }
  return JSON.stringify({ error: "result_too_large" });
}

function readArguments(raw: string): unknown {
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Plain, short values only: strings capped, so the log never stores a long input. */
function loggedArguments(args: Record<string, unknown>) {
  const logged: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string") logged[key] = value.slice(0, 100);
    else if (typeof value === "number" || typeof value === "boolean") logged[key] = value;
  }
  return logged;
}

/**
 * Runs one tool call as the bot's owner through the lease-fenced read RPCs.
 * Invalid arguments, a missing session and transient failures become a failed
 * result the model sees. A lost lease or revoked owner access stops the turn.
 */
export async function runBotTool(
  admin: Admin,
  fence: BotTurnFence,
  call: BotToolCall,
  signal: AbortSignal,
): Promise<BotToolOutcome> {
  const raw = readArguments(call.function.arguments);
  const identity = {
    p_turn_id: fence.turnId,
    p_attempt_id: fence.attemptId,
    p_lease_id: fence.leaseId,
  };
  const rpcSignal = AbortSignal.any([signal, AbortSignal.timeout(BOT_TURN_LIMITS.rpcTimeoutMs)]);

  const settle = (
    error: { code?: string } | null,
    data: unknown,
    summary: string,
    args: Record<string, string | number | boolean>,
  ): BotToolOutcome => {
    if (error?.code === "PT409") return { kind: "stop", reason: "lease_lost" };
    if (error?.code === "42501") return { kind: "stop", reason: "authorization_revoked" };
    if (error?.code === "22023") return failure("invalid_arguments", summary, args);
    if (error) return failure("unavailable", summary, args);
    if (data === null)
      return failure("not_found", summary, args, "No session you can see matches.");
    return {
      kind: "result",
      status: "succeeded",
      content: boundedJson(data),
      summary,
      arguments: args,
    };
  };

  if (call.function.name === "list_sessions") {
    const parsed = listArguments.safeParse(raw);
    if (!parsed.success)
      return failure(
        "invalid_arguments",
        "Listed sessions",
        {},
        parsed.error.issues[0]?.message.slice(0, 200),
      );
    const args = parsed.data;
    const { data, error } = await admin
      .rpc("list_bot_owner_sessions", {
        ...identity,
        ...(args.status ? { p_status: args.status } : {}),
        ...(args.search?.trim() ? { p_search: args.search } : {}),
        ...(args.factory ? { p_factory_slug: args.factory } : {}),
        ...(args.include_archived ? { p_include_archived: true } : {}),
        p_limit: args.limit ?? 10,
      })
      .abortSignal(rpcSignal);
    return settle(error, data, "Listed sessions", loggedArguments(args));
  }
  if (call.function.name === "get_session") {
    const parsed = getArguments.safeParse(raw);
    if (!parsed.success)
      return failure(
        "invalid_arguments",
        "Read a session",
        {},
        parsed.error.issues[0]?.message.slice(0, 200),
      );
    const args = parsed.data;
    const summary = args.number !== undefined ? `Read session #${args.number}` : "Read a session";
    const { data, error } = await admin
      .rpc("get_bot_owner_session", {
        ...identity,
        ...(args.number !== undefined
          ? { p_session_number: args.number }
          : { p_session_id: args.session_id! }),
      })
      .abortSignal(rpcSignal);
    return settle(error, data, summary, loggedArguments(args));
  }
  return failure("unknown_tool", "Used an unknown tool");
}
