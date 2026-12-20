import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { parseRunFailure } from "@/lib/pipeline/run-failure";
import type { Database } from "@/lib/supabase/database.types";

import {
  BOT_CARD_REFUSAL_CODES,
  BOT_SESSION_ACTIONS,
  BOT_TURN_LIMITS,
  type BotCardRefusalCode,
  type BotSessionAction,
} from "./contracts";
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

const inboxKinds = ["review", "clarification"] as const;

const sessionTargetProperties = {
  number: { type: "integer", minimum: 1, description: "The session number, as in #12." },
  session_id: { type: "string", description: "The session id (UUID)." },
} as const;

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
  {
    type: "function",
    function: {
      name: "list_inbox",
      description:
        "What waits on the member, exactly as their Inbox shows it: artifacts awaiting their review or approval (kind review) and clarification questions awaiting an answer (kind clarification), newest first, with counts. Failed sessions are not in the Inbox; use list_sessions with status failed for those.",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...inboxKinds], description: "Only this kind of item." },
          factory: {
            type: "string",
            maxLength: 60,
            description: "Only items of the factory with this slug.",
          },
          limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 10." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_artifact",
      description:
        "Read a session's stage artifact (the Markdown a stage produced) with its version, review decision and creation time. Without stage and version: the latest version of the session's current stage. The result also lists the stages with artifacts and the versions of the returned stage. A long body is cut and marked truncated.",
      parameters: {
        type: "object",
        properties: {
          ...sessionTargetProperties,
          stage: {
            type: "string",
            maxLength: 60,
            description: "Stage slug, such as plan or build. Default: the current stage.",
          },
          version: {
            type: "integer",
            minimum: 1,
            description: "Artifact version of that stage. Default: the latest.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_runs",
      description:
        "List a session's agent runs, newest first: stage, status, timing, whether it was a repair or a retry, the recorded failure reason, and token and cost usage (null when not recorded), plus totals over all runs. Use it to answer why a session failed or what it cost.",
      parameters: {
        type: "object",
        properties: {
          ...sessionTargetProperties,
          stage: { type: "string", maxLength: 60, description: "Only runs of this stage slug." },
          limit: { type: "integer", minimum: 1, maximum: 12, description: "Default 10." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_conversation",
      description:
        "Read a session's conversation as the session page shows it, oldest to newest: the initial prompt, the member's follow-ups and review feedback, review-ready notices and system events, plus its clarification questions and answers. Long messages are cut. To read further back, pass before with the oldest sequence you have.",
      parameters: {
        type: "object",
        properties: {
          ...sessionTargetProperties,
          limit: { type: "integer", minimum: 1, maximum: 25, description: "Default 15." },
          before: {
            type: "integer",
            minimum: 1,
            description: "Only messages with a lower sequence.",
          },
        },
        additionalProperties: false,
      },
    },
  },
];

/**
 * The one write tool, offered only on turns that answer a member message. It
 * changes nothing: it appends a card the member confirms in the chat.
 */
const PROPOSE_SESSION_ACTION: BotToolDefinition = {
  type: "function",
  function: {
    name: "propose_session_action",
    description:
      "Propose an action on one of the member's sessions as a card in this conversation. Nothing happens until the member clicks Confirm on the card, which runs the action as them. approve: approve the artifact awaiting their review. retry: run a session again whose latest run failed or was canceled. cancel: stop a session's running work. archive / unarchive: archive or restore the session. The card checks the session's current state; a refusal says why (not_found, invalid_state with a reason, not_allowed, budget_exhausted, limit_reached).",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...BOT_SESSION_ACTIONS] },
        number: { type: "integer", minimum: 1, description: "The session number, as in #12." },
      },
      required: ["action", "number"],
      additionalProperties: false,
    },
  },
};

/** The tools a turn offers: the read tools, plus the propose tool when the turn may write. */
export function botToolDefinitions(writesAllowed: boolean): readonly BotToolDefinition[] {
  return writesAllowed ? [...BOT_TOOL_DEFINITIONS, PROPOSE_SESSION_ACTION] : BOT_TOOL_DEFINITIONS;
}

const listArguments = z
  .object({
    status: z.enum(sessionStatuses).optional(),
    search: z.string().max(200).optional(),
    factory: z.string().max(60).optional(),
    include_archived: z.boolean().optional(),
    limit: z.number().int().min(1).max(25).optional(),
  })
  .strict();
const sessionTarget = {
  number: z.number().int().min(1).max(2_147_483_647).optional(),
  session_id: z.string().uuid().optional(),
};
const oneSession = <T extends { number?: number; session_id?: string }>(value: T) =>
  (value.number === undefined) !== (value.session_id === undefined);
const oneSessionMessage = { message: "Give exactly one of number or session_id." };
const stageSlug = z.string().trim().min(1).max(60);

const getArguments = z.object(sessionTarget).strict().refine(oneSession, oneSessionMessage);
const inboxArguments = z
  .object({
    kind: z.enum(inboxKinds).optional(),
    factory: z.string().max(60).optional(),
    limit: z.number().int().min(1).max(25).optional(),
  })
  .strict();
const artifactArguments = z
  .object({
    ...sessionTarget,
    stage: stageSlug.optional(),
    version: z.number().int().min(1).max(2_147_483_647).optional(),
  })
  .strict()
  .refine(oneSession, oneSessionMessage);
const runsArguments = z
  .object({
    ...sessionTarget,
    stage: stageSlug.optional(),
    limit: z.number().int().min(1).max(12).optional(),
  })
  .strict()
  .refine(oneSession, oneSessionMessage);
const conversationArguments = z
  .object({
    ...sessionTarget,
    limit: z.number().int().min(1).max(25).optional(),
    before: z.number().int().min(1).max(2_147_483_647).optional(),
  })
  .strict()
  .refine(oneSession, oneSessionMessage);

const proposeArguments = z
  .object({
    action: z.enum(BOT_SESSION_ACTIONS),
    number: z.number().int().min(1).max(2_147_483_647),
  })
  .strict();

const proposedCard = z.object({
  status: z.literal("confirmation_requested"),
  card: z.object({ message_id: z.string().uuid() }),
  session: z.object({ number: z.number(), title: z.string(), path: z.string() }).passthrough(),
});
const refusedCard = z.object({
  status: z.literal("refused"),
  code: z.enum(BOT_CARD_REFUSAL_CODES),
  reason: z.string().max(64).optional(),
  limit: z.number().optional(),
});

const ACTION_VERBS: Record<BotSessionAction, string> = {
  approve: "approving",
  retry: "retrying",
  cancel: "stopping",
  archive: "archiving",
  unarchive: "unarchiving",
};

/** The RPC arguments that name a session; the schemas guarantee exactly one. */
function sessionRpcTarget(args: { number?: number; session_id?: string }) {
  return args.number !== undefined
    ? { p_session_number: args.number }
    : { p_session_id: args.session_id! };
}

/** "#12" when named by number, otherwise "a session". */
function sessionLabel(args: { number?: number }) {
  return args.number !== undefined ? `#${args.number}` : "a session";
}

export type BotToolErrorCode =
  | "invalid_arguments"
  | "unknown_tool"
  | "not_found"
  | "unavailable"
  | BotCardRefusalCode;

export type BotToolOutcome =
  | {
      kind: "result";
      status: "succeeded" | "failed";
      /** JSON for the model, at most maxToolResultChars characters. */
      content: string;
      /** Shown in the log: no tool output, only what was asked. */
      summary: string;
      arguments: Record<string, string | number | boolean>;
      errorCode?: BotToolErrorCode;
      /**
       * The step already has its message, or may have: `card` when the RPC
       * stored the card as the step's message, `unknown` when its outcome is
       * unknown after a retry. Either way the runner appends no tool step and
       * moves to the next step.
       */
      stored?: "card" | "unknown";
    }
  | { kind: "stop"; reason: "lease_lost" | "authorization_revoked" | "message_conflict" };

/** What a write tool needs beyond the fence: the step it runs as. */
export type BotToolStep = {
  writesAllowed: boolean;
  step: number;
  /** botTurnRequestId(turn, step): the id of the step's message. */
  messageRequestId: string;
};

function failure(
  code: BotToolErrorCode,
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

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * List fields a result may shorten, and from which end. Conversations drop
 * their oldest messages (they are newest last); other lists drop their tail.
 */
const trimmableLists: ReadonlyArray<{ key: string; dropOldest: boolean }> = [
  { key: "sessions", dropOldest: false },
  { key: "items", dropOldest: false },
  { key: "runs", dropOldest: false },
  { key: "messages", dropOldest: true },
];

/** Cuts a text field of `record` (at `path`) by the overflow and marks it truncated. */
function shortenText(data: JsonRecord, path: readonly string[], limit: number): string | null {
  const parents: JsonRecord[] = [data];
  for (const key of path.slice(0, -1)) {
    const next = parents.at(-1)![key];
    if (!isRecord(next)) return null;
    parents.push(next);
  }
  const field = path.at(-1)!;
  const value = parents.at(-1)![field];
  if (typeof value !== "string") return null;
  const overflow = JSON.stringify(data).length - limit + 32;
  let rebuilt: JsonRecord = {
    ...parents.at(-1)!,
    [field]: value.slice(0, Math.max(0, value.length - overflow)),
    truncated: true,
  };
  for (let index = path.length - 2; index >= 0; index--) {
    rebuilt = { ...parents[index]!, [path[index]!]: rebuilt };
  }
  const text = JSON.stringify(rebuilt);
  return text.length <= limit ? text : null;
}

/**
 * Fits a result into maxToolResultChars. The RPCs already bound their output;
 * this is the backstop: a list loses entries (and reports has_more), a single
 * record has its long text shortened.
 */
export function boundedJson(data: unknown): string {
  const limit = BOT_TURN_LIMITS.maxToolResultChars;
  let text = JSON.stringify(data);
  if (text.length <= limit) return text;
  if (!isRecord(data)) return JSON.stringify({ error: "result_too_large" });
  for (const { key, dropOldest } of trimmableLists) {
    const list = data[key];
    if (!Array.isArray(list)) continue;
    const kept = [...list];
    while (kept.length > 0 && text.length > limit) {
      if (dropOldest) kept.shift();
      else kept.pop();
      text = JSON.stringify({ ...data, [key]: kept, has_more: true, truncated: true });
    }
    if (text.length <= limit) return text;
  }
  for (const path of [["prompt_excerpt"], ["artifact", "body_md"]]) {
    const shortened = shortenText(data, path, limit);
    if (shortened) return shortened;
  }
  return JSON.stringify({ error: "result_too_large" });
}

/** Adds the member-facing cause of each recorded run failure. */
function withFailureCauses(data: unknown): unknown {
  if (!isRecord(data) || !Array.isArray(data.runs)) return data;
  return {
    ...data,
    runs: data.runs.map((run: unknown) => {
      if (!isRecord(run) || !isRecord(run.failure)) return run;
      const failure = parseRunFailure(JSON.stringify({ version: 1, ...run.failure }));
      return failure
        ? {
            ...run,
            failure: { code: failure.code, category: failure.category, cause: failure.cause },
          }
        : { ...run, failure: null };
    }),
  };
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
  turnStep: BotToolStep = { writesAllowed: false, step: 0, messageRequestId: "" },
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
  const invalid = (summary: string, error: z.ZodError) =>
    failure("invalid_arguments", summary, {}, error.issues[0]?.message.slice(0, 200));

  switch (call.function.name) {
    case "list_sessions": {
      const parsed = listArguments.safeParse(raw);
      if (!parsed.success) return invalid("Listed sessions", parsed.error);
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
    case "get_session": {
      const parsed = getArguments.safeParse(raw);
      if (!parsed.success) return invalid("Read a session", parsed.error);
      const args = parsed.data;
      const { data, error } = await admin
        .rpc("get_bot_owner_session", { ...identity, ...sessionRpcTarget(args) })
        .abortSignal(rpcSignal);
      const summary = args.number !== undefined ? `Read session #${args.number}` : "Read a session";
      return settle(error, data, summary, loggedArguments(args));
    }
    case "list_inbox": {
      const parsed = inboxArguments.safeParse(raw);
      if (!parsed.success) return invalid("Checked the inbox", parsed.error);
      const args = parsed.data;
      const { data, error } = await admin
        .rpc("list_bot_owner_inbox", {
          ...identity,
          ...(args.kind ? { p_kind: args.kind } : {}),
          ...(args.factory ? { p_factory_slug: args.factory } : {}),
          p_limit: args.limit ?? 10,
        })
        .abortSignal(rpcSignal);
      const summary =
        args.kind === "review"
          ? "Checked the inbox for reviews"
          : args.kind === "clarification"
            ? "Checked the inbox for clarifications"
            : "Checked the inbox";
      return settle(error, data, summary, loggedArguments(args));
    }
    case "read_artifact": {
      const parsed = artifactArguments.safeParse(raw);
      if (!parsed.success) return invalid("Read an artifact", parsed.error);
      const args = parsed.data;
      const { data, error } = await admin
        .rpc("get_bot_owner_artifact", {
          ...identity,
          ...sessionRpcTarget(args),
          ...(args.stage ? { p_stage_slug: args.stage } : {}),
          ...(args.version !== undefined ? { p_version: args.version } : {}),
        })
        .abortSignal(rpcSignal);
      const artifact = `${args.stage ? `the ${args.stage.slice(0, 60)}` : "the latest"} artifact`;
      const summary = `Read ${args.version !== undefined ? `version ${args.version} of ` : ""}${artifact} of ${sessionLabel(args)}`;
      return settle(error, data, summary, loggedArguments(args));
    }
    case "list_runs": {
      const parsed = runsArguments.safeParse(raw);
      if (!parsed.success) return invalid("Listed runs", parsed.error);
      const args = parsed.data;
      const { data, error } = await admin
        .rpc("list_bot_owner_session_runs", {
          ...identity,
          ...sessionRpcTarget(args),
          ...(args.stage ? { p_stage_slug: args.stage } : {}),
          p_limit: args.limit ?? 10,
        })
        .abortSignal(rpcSignal);
      return settle(
        error,
        withFailureCauses(data),
        `Listed the runs of ${sessionLabel(args)}`,
        loggedArguments(args),
      );
    }
    case "read_conversation": {
      const parsed = conversationArguments.safeParse(raw);
      if (!parsed.success) return invalid("Read a conversation", parsed.error);
      const args = parsed.data;
      const { data, error } = await admin
        .rpc("get_bot_owner_session_conversation", {
          ...identity,
          ...sessionRpcTarget(args),
          p_limit: args.limit ?? 15,
          ...(args.before !== undefined ? { p_before_sequence: args.before } : {}),
        })
        .abortSignal(rpcSignal);
      return settle(
        error,
        data,
        `Read the conversation of ${sessionLabel(args)}`,
        loggedArguments(args),
      );
    }
    case "propose_session_action": {
      if (!turnStep.writesAllowed) return failure("unknown_tool", "Used an unknown tool");
      const parsed = proposeArguments.safeParse(raw);
      if (!parsed.success) return invalid("Proposed an action", parsed.error);
      return proposeSessionAction(admin, identity, parsed.data, turnStep, rpcSignal);
    }
    default:
      return failure("unknown_tool", "Used an unknown tool");
  }
}

/**
 * Appends a card through propose_bot_session_action. The card is the step's
 * message, so a stored card means no tool step. A call whose outcome is unknown
 * is retried once with the same inputs (a stored card comes back unchanged);
 * after that the step counts as used, because the card may exist.
 */
async function proposeSessionAction(
  admin: Admin,
  identity: { p_turn_id: string; p_attempt_id: string; p_lease_id: string },
  args: z.infer<typeof proposeArguments>,
  turnStep: BotToolStep,
  rpcSignal: AbortSignal,
): Promise<BotToolOutcome> {
  const verb = ACTION_VERBS[args.action];
  const logged = { action: args.action, number: args.number };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin
      .rpc("propose_bot_session_action", {
        ...identity,
        p_step: turnStep.step,
        p_message_request_id: turnStep.messageRequestId,
        p_action: args.action,
        p_session_number: args.number,
      })
      .abortSignal(rpcSignal);
    if (error?.code === "PT409") return { kind: "stop", reason: "lease_lost" };
    if (error?.code === "42501") return { kind: "stop", reason: "authorization_revoked" };
    if (error?.code === "P0005") return { kind: "stop", reason: "message_conflict" };
    if (error?.code === "22023")
      return failure("invalid_arguments", `Could not propose ${verb} #${args.number}`, logged);
    if (error || rpcSignal.aborted) continue;

    const proposed = proposedCard.safeParse(data);
    if (proposed.success) {
      return {
        kind: "result",
        status: "succeeded",
        stored: "card",
        content: JSON.stringify({
          status: "confirmation_requested",
          card: proposed.data.card,
          session: proposed.data.session,
          note: "A card is in the conversation. Nothing has changed: the member must click Confirm on it.",
        }),
        summary: `Proposed ${verb} #${args.number}`,
        arguments: logged,
      };
    }
    const refused = refusedCard.safeParse(data);
    if (refused.success) {
      return {
        kind: "result",
        status: "failed",
        content: JSON.stringify(refused.data),
        summary: `Could not propose ${verb} #${args.number}`,
        arguments: logged,
        errorCode: refused.data.code,
      };
    }
    break;
  }
  return {
    kind: "result",
    status: "failed",
    stored: "unknown",
    content: JSON.stringify({
      error: "unavailable",
      message:
        "Wallie could not confirm whether the card was added. Do not propose this again in this turn; tell the member to look for the card in the conversation.",
    }),
    summary: `Could not propose ${verb} #${args.number}`,
    arguments: logged,
    errorCode: "unavailable",
  };
}
