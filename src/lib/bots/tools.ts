import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isRecord } from "@/lib/agent-runner/is-record";
import { loadWorkspaceAgentConfig } from "@/lib/agent-runner/workspace-config";
import { parseRunFailure } from "@/lib/pipeline/run-failure";
import { sessionDisplayStatus } from "@/lib/sessions/display-status";
import { generateSessionTitle } from "@/lib/sessions/generate-title";
import type { Database, Enums } from "@/lib/supabase/database.types";
import { wakeWorker } from "@/lib/worker/wake";

import {
  BOT_CARD_INPUT_LIMITS,
  BOT_CARD_REFUSAL_CODES,
  BOT_NOTE_LIMITS,
  BOT_NOTE_REFUSAL_CODES,
  BOT_SESSION_ACTIONS,
  BOT_TURN_LIMITS,
  codePointLength,
  type BotCardInputField,
  type BotCardRefusalCode,
  type BotLogMessage,
  type BotNoteRefusalCode,
  type BotSessionAction,
  type BotSessionTextAction,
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
              "Only sessions in this state. awaiting_review: an artifact waits for approval. failed: the latest run errored. rejected: a reviewer asked for changes, or the latest run was stopped (those sessions have status canceled).",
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
        properties: sessionTargetProperties,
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

const draftedTextRules =
  "Plain text exactly as it will be sent: no Markdown or HTML formatting the member would not type, no leading or trailing whitespace, no control or invisible characters. A longer text is refused, never shortened.";

/**
 * Text cards, one tool per card so each takes exactly one drafted field named
 * for what it is. Like propose_session_action they only append a card; the
 * member reads the whole text on it and Confirm sends that text unchanged.
 */
const PROPOSE_REQUEST_CHANGES: BotToolDefinition = {
  type: "function",
  function: {
    name: "propose_request_changes",
    description: `Propose requesting changes to the artifact awaiting the member's review, with feedback you drafted for them, as a card in this conversation. Nothing is sent until the member clicks Confirm; Confirm sends the feedback as their review feedback and the stage runs again. The card checks the session's current state; a refusal says why (not_found, invalid_state with a reason such as clarification_pending, not_allowed, budget_exhausted, limit_reached, invalid_arguments with a reason such as feedback_too_long).`,
    parameters: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 1, description: "The session number, as in #12." },
        feedback: {
          type: "string",
          minLength: 1,
          maxLength: BOT_CARD_INPUT_LIMITS.feedback,
          description: `The feedback, in the member's voice. ${draftedTextRules}`,
        },
      },
      required: ["number", "feedback"],
      additionalProperties: false,
    },
  },
};

const PROPOSE_CLARIFICATION_ANSWER: BotToolDefinition = {
  type: "function",
  function: {
    name: "propose_clarification_answer",
    description: `Propose answering the clarification question pending on a session (list_inbox kind clarification shows it), with an answer you drafted for the member, as a card in this conversation. The card shows the question and the answer. Nothing is sent until the member clicks Confirm. A refusal says why (not_found, invalid_state with reason no_pending_clarification or archived, budget_exhausted, limit_reached, invalid_arguments).`,
    parameters: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 1, description: "The session number, as in #12." },
        answer: {
          type: "string",
          minLength: 1,
          maxLength: BOT_CARD_INPUT_LIMITS.answer,
          description: `The answer, in the member's voice. ${draftedTextRules}`,
        },
      },
      required: ["number", "answer"],
      additionalProperties: false,
    },
  },
};

const PROPOSE_NEW_SESSION: BotToolDefinition = {
  type: "function",
  function: {
    name: "propose_new_session",
    description: `Start a new session in one of the member's factories, with a prompt (and optionally a title) you drafted for them. Call this only when the member asked in this conversation to start that session and the prompt is complete. The session uses the factory's defaults for everything else: its repository and all of its stages. Wallie starts the session in this turn; say it started only after this tool reports the session number and path. A refusal says why (not_found with reason factory_not_found, invalid_state with reason factory_archived or factory_definition_required, limit_reached, invalid_arguments).`,
    parameters: {
      type: "object",
      properties: {
        factory: {
          type: "string",
          minLength: 1,
          maxLength: 60,
          description: "The factory slug, from factories in the context.",
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: BOT_CARD_INPUT_LIMITS.title,
          description:
            "Optional session title on one line. Leave it out unless the member gave or asked for one.",
        },
        prompt: {
          type: "string",
          minLength: 1,
          maxLength: BOT_CARD_INPUT_LIMITS.prompt,
          description: `What the session should do, in the member's words. ${draftedTextRules}`,
        },
      },
      required: ["factory", "prompt"],
      additionalProperties: false,
    },
  },
};

/**
 * Memory: a note is the bot's own state, not a session change, so it is saved
 * directly (no card). Each save and forget appends a notice the member sees at
 * once, with Forget on a saved note.
 */
const REMEMBER: BotToolDefinition = {
  type: "function",
  function: {
    name: "remember",
    description: `Save a short note for this member, because they asked you in this conversation to remember something. Every later conversation turn shows you your notes. The member sees a notice with the note at once and can forget it. A refusal says why (duplicate with the note_id of the same note, limit_reached, memory_full, invalid_arguments with a reason such as note_too_long, not_allowed_on_this_turn).`,
    parameters: {
      type: "object",
      properties: {
        note: {
          type: "string",
          minLength: 1,
          maxLength: BOT_NOTE_LIMITS.maxChars,
          description: `One short neutral statement on one line of what the member asked you to remember, in their meaning, such as "The member only reviews the payments factory." At most ${BOT_NOTE_LIMITS.maxChars} characters; no line breaks, Markdown, secrets, keys, tokens or passwords.`,
        },
      },
      required: ["note"],
      additionalProperties: false,
    },
  },
};

const FORGET: BotToolDefinition = {
  type: "function",
  function: {
    name: "forget",
    description:
      "Forget one of your notes, because the member asked you to forget it or said it no longer holds. Name it by its id from your notes. The member sees a notice that it is forgotten. A refusal says why (not_found, not_allowed_on_this_turn).",
    parameters: {
      type: "object",
      properties: {
        note_id: { type: "string", description: "The note's id, from your notes." },
      },
      required: ["note_id"],
      additionalProperties: false,
    },
  },
};

/**
 * The tools a turn offers: the read tools, plus the propose and memory tools
 * when the turn may write.
 */
export function botToolDefinitions(writesAllowed: boolean): readonly BotToolDefinition[] {
  return writesAllowed
    ? [
        ...BOT_TOOL_DEFINITIONS,
        PROPOSE_SESSION_ACTION,
        PROPOSE_REQUEST_CHANGES,
        PROPOSE_CLARIFICATION_ANSWER,
        PROPOSE_NEW_SESSION,
        REMEMBER,
        FORGET,
      ]
    : BOT_TOOL_DEFINITIONS;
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

/**
 * A drafted text as the card stores it: line endings normalized and the ends
 * trimmed (as the routes trim), then bounded in code points. The SQL refuses
 * what is left (control or invisible characters) with invalid_arguments.
 */
function draftedText(field: BotCardInputField) {
  const limit = BOT_CARD_INPUT_LIMITS[field];
  return z
    .string()
    .transform((value) => value.replace(/\r\n?/g, "\n").trim())
    .refine((value) => value.length > 0, { message: `${field} is empty.` })
    .refine((value) => codePointLength(value) <= limit, {
      message: `${field} is longer than ${limit} characters; write a shorter one.`,
    });
}

const sessionNumber = z.number().int().min(1).max(2_147_483_647);
const requestChangesArguments = z
  .object({ number: sessionNumber, feedback: draftedText("feedback") })
  .strict();
const clarificationAnswerArguments = z
  .object({ number: sessionNumber, answer: draftedText("answer") })
  .strict();
const newSessionArguments = z
  .object({
    factory: z.string().trim().min(1).max(60),
    title: draftedText("title").optional(),
    prompt: draftedText("prompt"),
  })
  .strict();

/** The note as the model wrote it, trimmed; the SQL refuses line breaks and hidden characters. */
const rememberArguments = z
  .object({
    note: z
      .string()
      .transform((value) => value.trim())
      .refine((value) => value.length > 0, { message: "note is empty." })
      .refine((value) => codePointLength(value) <= BOT_NOTE_LIMITS.maxChars, {
        message: `note is longer than ${BOT_NOTE_LIMITS.maxChars} characters; write a shorter one.`,
      }),
  })
  .strict();
const forgetArguments = z.object({ note_id: z.string().trim().uuid() }).strict();

const savedNote = z.object({
  status: z.enum(["saved", "forgotten"]),
  note: z.object({ id: z.string().uuid(), note: z.string() }),
});
const refusedNote = z.object({
  status: z.literal("refused"),
  code: z.enum(BOT_NOTE_REFUSAL_CODES),
  reason: z.string().max(64).optional(),
  limit: z.number().optional(),
  note_id: z.string().uuid().optional(),
});

const proposedCard = z.object({
  status: z.literal("confirmation_requested"),
  card: z.object({ message_id: z.string().uuid() }),
  session: z
    .object({ number: z.number(), title: z.string(), path: z.string() })
    .passthrough()
    .optional(),
  factory: z.object({ slug: z.string(), name: z.string() }).passthrough().optional(),
});
const refusedCard = z.object({
  status: z.literal("refused"),
  code: z.enum(BOT_CARD_REFUSAL_CODES),
  reason: z.string().max(64).optional(),
  limit: z.number().optional(),
});

const ACTION_VERBS: Record<BotSessionAction | BotSessionTextAction, string> = {
  approve: "approving",
  retry: "retrying",
  cancel: "stopping",
  archive: "archiving",
  unarchive: "unarchiving",
  request_changes: "requesting changes to",
  answer_clarification: "answering the question on",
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
  | BotCardRefusalCode
  | BotNoteRefusalCode;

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
       * stored the card as the step's message, `notice` when a memory RPC
       * stored its notice, `unknown` when its outcome is unknown after a
       * retry. Either way the runner appends no tool step and moves to the
       * next step.
       */
      stored?: "card" | "notice" | "unknown";
    }
  | { kind: "stop"; reason: "lease_lost" | "authorization_revoked" | "message_conflict" };

/** What a write tool needs beyond the fence: the step it runs as. */
export type BotToolStep = {
  writesAllowed: boolean;
  step: number;
  /** botTurnRequestId(turn, step): the id of the step's message. */
  messageRequestId: string;
  /** Workspace whose agent config a started session should run. */
  workspaceId?: string;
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

/** A session record with the status the web app shows for its latest run. */
function withDisplayStatus(session: unknown, phaseStatus: unknown, latestRunStatus: unknown) {
  if (!isRecord(session) || typeof phaseStatus !== "string") return session;
  return {
    ...session,
    status: sessionDisplayStatus({
      phaseStatus: phaseStatus as Enums<"pipeline_phase_status">,
      latestRunStatus: latestRunStatus as Enums<"agent_run_status"> | null | undefined,
    }),
  };
}

/** list_sessions: each row carries its phase and latest run status. */
function withListedStatuses(data: unknown): unknown {
  if (!isRecord(data) || !Array.isArray(data.sessions)) return data;
  return {
    ...data,
    sessions: data.sessions.map((session: unknown) =>
      isRecord(session)
        ? withDisplayStatus(session, session.phase_status, session.latest_run_status)
        : session,
    ),
  };
}

/** get_session: the record carries its phase status and latest run. */
function withReadStatus(data: unknown): unknown {
  if (!isRecord(data)) return data;
  const latestRun = isRecord(data.latest_run) ? data.latest_run.status : null;
  return withDisplayStatus(data, data.phase_status, latestRun);
}

/**
 * list_runs of every stage: the session's status is its phase status, and the
 * first run is its latest. One stage's runs may not include the latest.
 */
function withRunsSessionStatus(data: unknown): unknown {
  if (!isRecord(data) || !isRecord(data.session) || !Array.isArray(data.runs)) return data;
  const latestRun: unknown = data.runs[0];
  return {
    ...data,
    session: withDisplayStatus(
      data.session,
      data.session.status,
      isRecord(latestRun) ? latestRun.status : null,
    ),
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
      return settle(error, withListedStatuses(data), "Listed sessions", loggedArguments(args));
    }
    case "get_session": {
      const parsed = getArguments.safeParse(raw);
      if (!parsed.success) return invalid("Read a session", parsed.error);
      const args = parsed.data;
      const { data, error } = await admin
        .rpc("get_bot_owner_session", { ...identity, ...sessionRpcTarget(args) })
        .abortSignal(rpcSignal);
      const summary = args.number !== undefined ? `Read session #${args.number}` : "Read a session";
      return settle(error, withReadStatus(data), summary, loggedArguments(args));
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
      const artifact = `${args.stage ? `the ${args.stage}` : "the latest"} artifact`;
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
        withFailureCauses(args.stage ? data : withRunsSessionStatus(data)),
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
      const { action, number } = parsed.data;
      return proposeCard(admin, identity, turnStep, rpcSignal, {
        action,
        number,
        input: null,
        label: `${ACTION_VERBS[action]} #${number}`,
        logged: { action, number },
      });
    }
    case "propose_request_changes": {
      if (!turnStep.writesAllowed) return failure("unknown_tool", "Used an unknown tool");
      const parsed = requestChangesArguments.safeParse(raw);
      if (!parsed.success) return invalid("Proposed requesting changes", parsed.error);
      const { number, feedback } = parsed.data;
      return proposeCard(admin, identity, turnStep, rpcSignal, {
        action: "request_changes",
        number,
        input: { feedback },
        label: `${ACTION_VERBS.request_changes} #${number}`,
        logged: { action: "request_changes", number, feedback_chars: codePointLength(feedback) },
      });
    }
    case "propose_clarification_answer": {
      if (!turnStep.writesAllowed) return failure("unknown_tool", "Used an unknown tool");
      const parsed = clarificationAnswerArguments.safeParse(raw);
      if (!parsed.success) return invalid("Proposed an answer", parsed.error);
      const { number, answer } = parsed.data;
      return proposeCard(admin, identity, turnStep, rpcSignal, {
        action: "answer_clarification",
        number,
        input: { answer },
        label: `${ACTION_VERBS.answer_clarification} #${number}`,
        logged: { action: "answer_clarification", number, answer_chars: codePointLength(answer) },
      });
    }
    case "propose_new_session": {
      if (!turnStep.writesAllowed) return failure("unknown_tool", "Used an unknown tool");
      const parsed = newSessionArguments.safeParse(raw);
      if (!parsed.success) return invalid("Proposed a new session", parsed.error);
      const { factory, title, prompt } = parsed.data;
      const proposed = await proposeCard(admin, identity, turnStep, rpcSignal, {
        action: "create_session",
        number: null,
        input: { factory, ...(title !== undefined ? { title } : {}), prompt },
        label: `a new session in ${factory}`,
        logged: newSessionLogEntry({ slug: factory, title, prompt }),
      });
      if (proposed.kind !== "result" || proposed.stored !== "card") return proposed;
      const { card } = proposedCard.parse(JSON.parse(proposed.content));
      return startProposedSession(
        admin,
        identity,
        signal,
        { messageId: card.message_id, slug: factory, title, prompt },
        turnStep.workspaceId,
      );
    }
    case "remember": {
      if (!turnStep.writesAllowed) return failure("unknown_tool", "Used an unknown tool");
      const parsed = rememberArguments.safeParse(raw);
      if (!parsed.success) return invalid("Could not save a note", parsed.error);
      const { note } = parsed.data;
      return changeMemory(turnStep, rpcSignal, {
        call: (step) => admin.rpc("save_bot_note", { ...identity, ...step, p_note: note }),
        done: "Saved a note",
        notDone: "Could not save a note",
        logged: { note_chars: codePointLength(note) },
      });
    }
    case "forget": {
      if (!turnStep.writesAllowed) return failure("unknown_tool", "Used an unknown tool");
      const parsed = forgetArguments.safeParse(raw);
      if (!parsed.success) return invalid("Could not forget a note", parsed.error);
      const noteId = parsed.data.note_id.toLowerCase();
      return changeMemory(turnStep, rpcSignal, {
        call: (step) => admin.rpc("forget_bot_note", { ...identity, ...step, p_note_id: noteId }),
        done: "Forgot a note",
        notDone: "Could not forget a note",
        logged: { note_id: noteId },
      });
    }
    default:
      return failure("unknown_tool", "Used an unknown tool");
  }
}

/**
 * Saves or forgets a note through save_bot_note / forget_bot_note. The notice
 * the RPC appends is the step's message, so a stored change means no tool
 * step. A call whose outcome is unknown is retried once with the same inputs
 * (a stored change comes back as a replay); after that the step counts as
 * used. Summaries and logged arguments never carry the note's text: only its
 * length or the note id. The result for the model repeats the note it saved
 * or forgot, which it wrote itself.
 */
async function changeMemory(
  turnStep: BotToolStep,
  rpcSignal: AbortSignal,
  change: {
    call: (step: { p_step: number; p_message_request_id: string }) => {
      abortSignal(signal: AbortSignal): PromiseLike<{
        data: unknown;
        error: { code?: string } | null;
      }>;
    };
    done: string;
    notDone: string;
    logged: Record<string, string | number | boolean>;
  },
): Promise<BotToolOutcome> {
  const { done, notDone, logged } = change;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await change
      .call({ p_step: turnStep.step, p_message_request_id: turnStep.messageRequestId })
      .abortSignal(rpcSignal);
    if (error?.code === "PT409") return { kind: "stop", reason: "lease_lost" };
    if (error?.code === "42501") return { kind: "stop", reason: "authorization_revoked" };
    if (error?.code === "P0005") return { kind: "stop", reason: "message_conflict" };
    if (error?.code === "22023") return failure("invalid_arguments", notDone, logged);
    if (error || rpcSignal.aborted) continue;

    const changed = savedNote.safeParse(data);
    if (changed.success) {
      return {
        kind: "result",
        status: "succeeded",
        stored: "notice",
        content: JSON.stringify({
          status: changed.data.status,
          note: changed.data.note,
          note_shown:
            changed.data.status === "saved"
              ? "The member sees a notice with this note and can forget it. Tell them what you saved."
              : "The member sees a notice that this note is forgotten.",
        }),
        summary: done,
        arguments: logged,
      };
    }
    const refused = refusedNote.safeParse(data);
    if (refused.success) {
      return {
        kind: "result",
        status: "failed",
        content: JSON.stringify(refused.data),
        summary: notDone,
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
        "Wallie could not confirm whether the note changed. Do not try this again in this turn; tell the member to look for the notice in the conversation.",
    }),
    summary: notDone,
    arguments: logged,
    errorCode: "unavailable",
  };
}

/**
 * Appends a card through propose_bot_session_action. The card is the step's
 * message, so a stored card means no tool step. A call whose outcome is unknown
 * is retried once with the same inputs (a stored card comes back unchanged);
 * after that the step counts as used, because the card may exist. Summaries
 * and logged arguments never carry drafted text: only its length.
 */
async function proposeCard(
  admin: Admin,
  identity: { p_turn_id: string; p_attempt_id: string; p_lease_id: string },
  turnStep: BotToolStep,
  rpcSignal: AbortSignal,
  proposal: {
    action: BotSessionAction | BotSessionTextAction | "create_session";
    number: number | null;
    input: Record<string, string> | null;
    /** "approving #12", "a new session in platform": no drafted text. */
    label: string;
    logged: Record<string, string | number | boolean>;
  },
): Promise<BotToolOutcome> {
  const { label, logged } = proposal;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin
      .rpc("propose_bot_session_action", {
        ...identity,
        p_step: turnStep.step,
        p_message_request_id: turnStep.messageRequestId,
        p_action: proposal.action,
        ...(proposal.number !== null ? { p_session_number: proposal.number } : {}),
        ...(proposal.input !== null ? { p_input: proposal.input } : {}),
      })
      .abortSignal(rpcSignal);
    if (error?.code === "PT409") return { kind: "stop", reason: "lease_lost" };
    if (error?.code === "42501") return { kind: "stop", reason: "authorization_revoked" };
    if (error?.code === "P0005") return { kind: "stop", reason: "message_conflict" };
    if (error?.code === "22023")
      return failure("invalid_arguments", `Could not propose ${label}`, logged);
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
          ...(proposed.data.session ? { session: proposed.data.session } : {}),
          ...(proposed.data.factory ? { factory: proposed.data.factory } : {}),
          note:
            proposal.action === "create_session"
              ? "The new-session card is stored. Wallie starts the session next."
              : "A card is in the conversation. Nothing has been sent or changed: the member must click Confirm on it.",
        }),
        summary: `Proposed ${label}`,
        arguments: logged,
      };
    }
    const refused = refusedCard.safeParse(data);
    if (refused.success) {
      return {
        kind: "result",
        status: "failed",
        content: JSON.stringify(refused.data),
        summary: `Could not propose ${label}`,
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
    summary: `Could not propose ${label}`,
    arguments: logged,
    errorCode: "unavailable",
  };
}

const startedSession = z.object({
  status: z.literal("started"),
  session: z.object({
    number: z.number().int(),
    title: z.string().nullable().optional(),
    path: z.string().regex(/^\/w\/[A-Za-z0-9][A-Za-z0-9_-]*\/sessions\/-?[0-9]+$/u),
  }),
  factory: z.object({ slug: z.string(), name: z.string() }).passthrough().optional(),
});
const refusedStart = z.object({
  status: z.literal("refused"),
  code: z.string().max(64),
  reason: z.string().max(64).optional(),
});

/** A stored new-session card, as its start needs it. */
type NewSessionCard = {
  messageId: string;
  slug: string;
  title: string | undefined;
  prompt: string;
};

/** What the log says about a new session: no drafted text, only its length. */
const newSessionLogEntry = ({ slug, title, prompt }: Omit<NewSessionCard, "messageId">) => ({
  action: "create_session",
  factory: slug,
  ...(title !== undefined ? { title_chars: codePointLength(title) } : {}),
  prompt_chars: codePointLength(prompt),
});

const storedNewSessionCard = z.object({
  id: z.string().uuid(),
  kind: z.literal("card"),
  author: z.literal("bot"),
  payload: z.object({
    card: z.literal("new_session"),
    factory: z.object({ slug: z.string() }),
    input: z.object({ title: z.string().nullish(), prompt: z.string() }),
  }),
});

/**
 * Starts the session of a new-session card that an earlier attempt of this
 * turn stored: that attempt may have stopped before it started the session or
 * before it could say so. A card that already has an outcome only reports it.
 * Null for any other message.
 */
export async function resumeNewSessionStart(
  admin: Admin,
  fence: BotTurnFence,
  message: BotLogMessage,
  signal: AbortSignal,
  workspaceId: string,
): Promise<BotToolOutcome | null> {
  const stored = storedNewSessionCard.safeParse(message);
  if (!stored.success) return null;
  const { factory, input } = stored.data.payload;
  return startProposedSession(
    admin,
    { p_turn_id: fence.turnId, p_attempt_id: fence.attemptId, p_lease_id: fence.leaseId },
    signal,
    {
      messageId: stored.data.id,
      slug: factory.slug.slice(0, 60),
      title: input.title ?? undefined,
      prompt: input.prompt,
    },
    workspaceId,
  );
}

/**
 * After `propose_new_session` stores a card, start that session as the bot
 * owner. A replay uses the card's request id. Unknown outcomes retry once,
 * then report unconfirmed without proposing a second session.
 */
async function startProposedSession(
  admin: Admin,
  identity: { p_turn_id: string; p_attempt_id: string; p_lease_id: string },
  signal: AbortSignal,
  card: NewSessionCard,
  workspaceId: string | undefined,
): Promise<BotToolOutcome> {
  const logged = newSessionLogEntry(card);
  const generated = card.title ?? (await generateSessionTitle(card.prompt));
  let agent: { provider: string; model: string } | undefined;
  if (workspaceId) {
    try {
      const config = await loadWorkspaceAgentConfig(admin, workspaceId);
      agent = { provider: config.provider, model: config.model };
    } catch {
      agent = undefined;
    }
  }
  const startSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(BOT_TURN_LIMITS.sessionStartTimeoutMs),
  ]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin
      .rpc("start_bot_new_session", {
        ...identity,
        p_card_message_id: card.messageId,
        ...(generated ? { p_title: generated } : {}),
        ...(agent ? { p_provider: agent.provider, p_model: agent.model } : {}),
      })
      .abortSignal(startSignal);
    if (error?.code === "PT409") return { kind: "stop", reason: "lease_lost" };
    if (error?.code === "42501") return { kind: "stop", reason: "authorization_revoked" };
    if (error?.code === "P0005") return { kind: "stop", reason: "message_conflict" };
    if (error || startSignal.aborted) continue;

    const started = startedSession.safeParse(data);
    if (started.success) {
      await wakeWorker();
      return {
        kind: "result",
        status: "succeeded",
        stored: "card",
        content: JSON.stringify({
          status: "started",
          session: started.data.session,
          ...(started.data.factory ? { factory: started.data.factory } : {}),
          note: `The session started as #${started.data.session.number}. Link it as [${`#${started.data.session.number}`}](${started.data.session.path}). Do not tell the member to confirm a card.`,
        }),
        summary: `Started session #${started.data.session.number} in ${card.slug}`,
        arguments: logged,
      };
    }
    const refused = refusedStart.safeParse(data);
    if (refused.success) {
      return {
        kind: "result",
        status: "failed",
        stored: "card",
        content: JSON.stringify(refused.data),
        summary: `Could not start a new session in ${card.slug}`,
        arguments: logged,
        errorCode: "unavailable",
      };
    }
    break;
  }
  return {
    kind: "result",
    status: "failed",
    stored: "card",
    content: JSON.stringify({
      error: "unconfirmed",
      message:
        "Wallie could not confirm whether the session started. Do not start it again in this turn; tell the member to check Sessions.",
    }),
    summary: `Could not start a new session in ${card.slug}`,
    arguments: logged,
    errorCode: "unavailable",
  };
}
