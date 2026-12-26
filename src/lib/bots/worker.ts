import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { botEnvSchema } from "@/env/worker";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import type { Database, Json } from "@/lib/supabase/database.types";

import {
  BOT_CONTEXT_RECORD_LIMITS,
  BOT_OPENROUTER_SECRET_NAME,
  BOT_THREAD_SUMMARY_LIMITS,
  BOT_TURN_ERROR_DETAILS,
  BOT_TURN_LIMITS,
  botLogMessageSchema,
  botNoticeCode,
  botThreadSummaryProblem,
  botThreadSummarySavedSchema,
  botThreadSummaryStateSchema,
  botTurnClaimSchema,
  botTurnContextSchema,
  type BotLogMessage,
  type BotThreadSummaryState,
  type BotTurnClaim,
  type BotTurnErrorCode,
  type BotUsage,
} from "./contracts";
import { buildBotBriefMessages } from "./brief";
import {
  BOT_BRIEF_LIMITS,
  botBriefMark,
  botTurnBriefSchema,
  type BotTurnBrief,
} from "./brief-contracts";
import { loadAnsweredImageParts } from "./message-images";
import { parseBotBrief } from "./message-payload";
import {
  addBotUsage,
  requestBotCompletion,
  type BotChatMessage,
  type BotCompletionOutcome,
} from "./openrouter";
import {
  botToolResultContent,
  buildBotMessages,
  selectContextWindow,
  turnProposals,
  type BotConversation,
  type BotEarlierHistory,
} from "./prompt";
import {
  buildBotContextRecords,
  cardResolutionRequestId,
  cardResolutionsById,
  type BotContextRecord,
} from "./records";
import {
  createBotReplyPublisher,
  type BotReplyStepStream,
  type BotReplyStreamTransport,
} from "./reply-stream-publisher";
import { botTurnRequestId } from "./request-id";
import { botModelCallBeginSchema, type BotSpendRefusalCode } from "./spend-contracts";
import {
  buildBotSummaryMessages,
  sanitizeBotThreadSummary,
  selectSummaryInput,
  type BotThreadSummaryLimits,
} from "./summary";
import {
  botToolDefinitions,
  resumeNewSessionStart,
  runBotTool,
  type BotToolOutcome,
  type BotTurnFence,
} from "./tools";

type Admin = SupabaseClient<Database>;
export type BotWorkerRuntime = "node" | "workerd";

export type BotTurnDependencies = {
  /** OpenRouter transport; tests pass a fake. */
  fetcher?: typeof fetch;
  decrypt?: (ciphertext: string) => string;
  /** Overrides for tests. */
  limits?: Partial<Record<keyof typeof BOT_TURN_LIMITS, number>>;
  /** Overrides of BOT_THREAD_SUMMARY_LIMITS for tests. */
  summaryLimits?: Partial<Record<keyof BotThreadSummaryLimits, number>>;
  /**
   * The model of a bot whose owner and workspace chose none;
   * `resolveBotModel()` when absent.
   */
  model?: string;
  /**
   * Where the answer is broadcast while it is written (see reply-stream.ts).
   * Absent: the model calls do not stream.
   */
  replyStream?: BotReplyStreamTransport;
};

/**
 * How an attempt ended. `lost`: nothing more was written, because the lease or
 * the owner's authority went away, or because a stored outcome could not be
 * recorded on the turn. Lease recovery picks the turn up again.
 */
export type BotTurnResult = "succeeded" | "failed" | "lost";

const completionFailures: Record<
  Exclude<BotCompletionOutcome["status"], "completed">,
  BotTurnErrorCode
> = {
  unauthorized: "openrouter_key_rejected",
  payment_required: "openrouter_payment_required",
  timeout: "turn_timeout",
  unavailable: "provider_unavailable",
  invalid_response: "provider_invalid_response",
};

const zeroUsage: BotUsage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

class LeaseLost extends Error {
  constructor() {
    super("The bot turn lease is no longer held.");
  }
}
class MessageConflict extends Error {
  constructor() {
    super("A bot turn message request id was reused for different input.");
  }
}

/**
 * The last fallback model: a bot whose owner chose none (`bots.model` is
 * null) in a workspace without a default bot model runs on WALLIE_BOT_MODEL.
 * Throws on an invalid value.
 */
export function resolveBotModel(input: Record<string, string | undefined> = process.env) {
  return botEnvSchema.parse({ WALLIE_BOT_MODEL: input.WALLIE_BOT_MODEL }).WALLIE_BOT_MODEL;
}

/** A note this turn saved or forgot: its notice is the step's message, like a card. */
function isMemoryNotice(message: BotLogMessage) {
  const code = message.payload.code;
  return message.kind === "notice" && (code === "memory_saved" || code === "memory_forgotten");
}

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function log(event: string, claim: BotTurnClaim, detail: Record<string, unknown> = {}) {
  // Ids and codes only: never message text, tool output or key material.
  console.info("[bot-turn]", {
    event,
    turnId: claim.turn_id,
    attempt: claim.attempt_count,
    ...detail,
  });
}

/**
 * Runs one claimed attempt of a bot turn: begin, read context, run the tool
 * loop against OpenRouter with the workspace's own key, append tool steps and
 * the answer, finish with this attempt's usage. Stops writing as soon as the
 * lease is lost (heartbeat null, append PT409, finish false) or the owner's
 * access is revoked.
 */
export async function runClaimedBotTurn(
  admin: Admin,
  claim: BotTurnClaim,
  runtime: BotWorkerRuntime,
  dependencies: BotTurnDependencies = {},
): Promise<BotTurnResult> {
  const limits = { ...BOT_TURN_LIMITS, ...dependencies.limits };
  const summaryLimits: BotThreadSummaryLimits = {
    ...BOT_THREAD_SUMMARY_LIMITS,
    ...dependencies.summaryLimits,
  } as BotThreadSummaryLimits;
  const decrypt = dependencies.decrypt ?? decryptSecretValue;
  // The worker's default until begin_bot_turn names the owner's or the workspace's choice.
  let model = dependencies.model ?? resolveBotModel();
  const fence: BotTurnFence = {
    turnId: claim.turn_id,
    attemptId: claim.attempt_id,
    leaseId: claim.lease_id,
  };
  const identity = {
    p_turn_id: fence.turnId,
    p_attempt_id: fence.attemptId,
    p_lease_id: fence.leaseId,
  };
  const startedAt = Date.now();
  const deadlineMs = Date.parse(claim.deadline_at);
  // The attempt's own budget, inside the deadline with room to finish.
  const budgetEndsAt = Math.min(startedAt + limits.maxTurnMs, deadlineMs - limits.safetyMarginMs);

  // Aborted once the lease is gone (heartbeat null, an append or another
  // fenced RPC refused, or the local lease bound passed): RPCs stop at once and
  // nothing more is written. A model call already sent is the exception: it is
  // never aborted for a lost lease (stopped, archived, revoked or expired).
  // A call that was sent may be billed however the connection ends, streamed
  // or not, and only its answer says how much; waiting for the answer is what
  // lets record_bot_model_call (fenced by the ledger row's own ids, not the live
  // lease) record its cost, so a Stop can never hide spend from the dollar
  // limit. The call stays bounded by its own timeout. After it, assertLease
  // and the fenced RPCs (begin_bot_model_call before any further call, every
  // read tool, append) stop the attempt before it spends again.
  const lost = new AbortController();
  let leaseExpiresAt = Date.parse(claim.lease_expires_at);
  const rpcSignal = () => AbortSignal.any([lost.signal, AbortSignal.timeout(limits.rpcTimeoutMs)]);
  const assertLease = () => {
    if (Date.now() >= leaseExpiresAt - limits.safetyMarginMs / 3) lost.abort();
    if (lost.signal.aborted) throw new LeaseLost();
  };

  let heartbeating = false;
  const heartbeat = async () => {
    if (heartbeating || lost.signal.aborted) return;
    heartbeating = true;
    try {
      const { data, error } = await admin
        .rpc("heartbeat_bot_turn", identity)
        .abortSignal(AbortSignal.timeout(limits.rpcTimeoutMs));
      if (error) {
        // Transient: the local lease bound still stops the attempt in time.
        if (Date.now() >= leaseExpiresAt - limits.safetyMarginMs / 3) lost.abort();
      } else if (data === null) {
        lost.abort();
      } else {
        leaseExpiresAt = Date.parse(data);
      }
    } catch {
      if (Date.now() >= leaseExpiresAt - limits.safetyMarginMs / 3) lost.abort();
    } finally {
      heartbeating = false;
    }
  };
  const timer = setInterval(() => void heartbeat(), limits.heartbeatIntervalMs);

  let step = 0;
  let usage: BotUsage = zeroUsage;
  // A brief turn: nobody asked for it, and the session-event notice is already
  // in the thread, so it fails without a notice. The claim says so before
  // begin_bot_turn returns `brief`: only a brief wakes on a session event.
  let quiet = claim.wake_reason === "session_event";
  // Set before a final message is sent: from then on it may be stored, whatever the response says.
  let terminalAttempted = false;

  const append = async (
    author: "bot" | "system",
    kind: "message" | "tool_step" | "notice",
    body: string,
    payload: Record<string, Json>,
  ) => {
    assertLease();
    if (payload.final === true) terminalAttempted = true;
    const current = step;
    const input = {
      ...identity,
      p_request_id: botTurnRequestId(fence.turnId, current),
      p_author: author,
      p_kind: kind,
      p_body_md: body,
      p_payload: { ...payload, step: current },
    };
    for (let attempt = 0; ; attempt++) {
      const { error } = await admin.rpc("append_bot_turn_message", input).abortSignal(rpcSignal());
      if (!error) break;
      if (error.code === "PT409") {
        lost.abort();
        throw new LeaseLost();
      }
      if (error.code === "P0005") throw new MessageConflict();
      // Same request id and input: a retry returns the stored row if the first call landed.
      if (attempt >= 1 || lost.signal.aborted) {
        // The step may have landed; never reuse its request id for other input.
        step = current + 1;
        throw new Error("Could not append a bot turn message.");
      }
    }
    step = current + 1;
  };

  const finish = async (status: "succeeded" | "failed", code?: BotTurnErrorCode) => {
    if (lost.signal.aborted) return "lost" as const;
    const input = {
      ...identity,
      p_status: status,
      ...(usage.inputTokens === null ? {} : { p_input_tokens: usage.inputTokens }),
      ...(usage.outputTokens === null ? {} : { p_output_tokens: usage.outputTokens }),
      ...(usage.costUsd === null ? {} : { p_cost_usd: usage.costUsd }),
      ...(code ? { p_error_code: code, p_error_detail: BOT_TURN_ERROR_DETAILS[code] } : {}),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, error } = await admin.rpc("finish_bot_turn", input).abortSignal(rpcSignal());
      if (!error) {
        if (data !== true) {
          lost.abort();
          return "lost" as const;
        }
        log("finished", claim, { status, errorCode: code, runtime });
        return status;
      }
    }
    // Unfinished: the lease expires and recovery retries the turn.
    throw new Error("Could not finish the bot turn.");
  };

  const readOwnMessages = async () => {
    const own = await admin
      .from("bot_messages")
      .select("id, sequence, author, kind, body_md, payload, turn_id")
      .eq("bot_id", claim.bot_id)
      .eq("turn_id", claim.turn_id)
      .in("author", ["bot", "system"])
      .order("sequence", { ascending: true })
      .limit(64)
      .abortSignal(rpcSignal());
    if (own.error) throw new Error("Could not read the bot turn's messages.");
    return own.data.map((row) => botLogMessageSchema.parse(row));
  };

  /** Ends the attempt the way a write tool that could not go on asks for. */
  const stopForTool = async (reason: Extract<BotToolOutcome, { kind: "stop" }>["reason"]) => {
    if (reason === "message_conflict") throw new MessageConflict();
    // Heartbeat cancels a revoked turn; a lost lease needs nothing more.
    if (reason === "authorization_revoked") await heartbeat();
    lost.abort();
    return "lost" as const;
  };

  /** Finishes the turn the way its stored final message says it ended. */
  const finishAsStored = (terminal: BotLogMessage) => {
    const code = terminal.payload.error_code;
    return typeof code === "string" && code in BOT_TURN_ERROR_DETAILS
      ? finish("failed", code as BotTurnErrorCode)
      : finish("succeeded");
  };
  const storedTerminal = (stored: BotLogMessage[]) =>
    stored.find((message) => message.payload.final === true);

  const fail = async (code: BotTurnErrorCode, details: Record<string, Json> = {}) => {
    if (quiet) return finish("failed", code);
    await append("system", "notice", BOT_TURN_ERROR_DETAILS[code], {
      ...details,
      code: botNoticeCode(code),
      error_code: code,
      final: true,
      ...(botNoticeCode(code) === "openrouter_key_required"
        ? { secret_name: BOT_OPENROUTER_SECRET_NAME, settings: "workspace_integrations" }
        : {}),
    });
    return finish("failed", code);
  };

  /**
   * Opens this step's row in the usage ledger before its model call, or
   * learns that the member is over a spend limit (`begin_bot_model_call`
   * checks under the lease). Idempotent per attempt and step, so a call whose
   * outcome is unknown is asked once more.
   */
  const beginModelCall = async (): Promise<
    { allowed: true } | { allowed: false; code: BotSpendRefusalCode; retryAt: string | null }
  > => {
    assertLease();
    const input = { ...identity, p_step: step, p_model: model };
    for (let attempt = 0; ; attempt++) {
      const { data, error } = await admin
        .rpc("begin_bot_model_call", input)
        .abortSignal(rpcSignal());
      if (!error) {
        const begun = botModelCallBeginSchema.safeParse(data);
        if (!begun.success) throw new Error("The model call admission was invalid.");
        if (begun.data.status === "allowed") return { allowed: true };
        return { allowed: false, code: begun.data.code, retryAt: begun.data.retry_at };
      }
      if (error.code === "PT409") {
        lost.abort();
        throw new LeaseLost();
      }
      if (error.code === "42501") {
        // The owner lost access: heartbeat cancels the turn.
        await heartbeat();
        lost.abort();
        throw new LeaseLost();
      }
      if (error.code === "P0005") throw new MessageConflict();
      if (attempt >= 1 || lost.signal.aborted) throw new Error("Could not begin a model call.");
    }
  };

  /**
   * Completes this step's ledger row with what the response reported. Usage
   * the response did not report stays unknown: nothing is written for it.
   * Fenced by the ids the row was begun under, not by the turn's live lease,
   * so a response that arrived is accounted for however the turn ends (lost
   * lease, canceled, owner revoked). Failing to record never fails the turn.
   */
  const recordModelCall = async (callUsage: BotUsage) => {
    if (
      callUsage.inputTokens === null &&
      callUsage.outputTokens === null &&
      callUsage.costUsd === null
    )
      return;
    const input = {
      ...identity,
      p_step: step,
      ...(callUsage.inputTokens === null ? {} : { p_input_tokens: callUsage.inputTokens }),
      ...(callUsage.outputTokens === null ? {} : { p_output_tokens: callUsage.outputTokens }),
      ...(callUsage.costUsd === null ? {} : { p_cost_usd: callUsage.costUsd }),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const { error } = await admin
        .rpc("record_bot_model_call", input)
        .abortSignal(AbortSignal.timeout(limits.rpcTimeoutMs));
      if (!error) return;
      if (["PT409", "P0002", "P0005", "22023"].includes(error.code)) {
        log("model_call_not_recorded", claim, { step, code: error.code, runtime });
        return;
      }
    }
    log("model_call_not_recorded", claim, { step, runtime });
  };

  /**
   * The bot's thread summary for this turn (`get_bot_thread_summary`), or
   * null when it cannot be read: a turn never fails for want of its summary.
   * A lost lease or revoked owner stops the attempt like any other read.
   */
  const readThreadSummary = async (): Promise<BotThreadSummaryState | null> => {
    assertLease();
    let result: Awaited<ReturnType<typeof readSummaryRpc>>;
    try {
      result = await readSummaryRpc();
    } catch {
      log("thread_summary_unavailable", claim, { runtime });
      return null;
    }
    if (result.error) {
      if (result.error.code === "PT409") {
        lost.abort();
        throw new LeaseLost();
      }
      if (result.error.code === "42501") {
        await heartbeat();
        lost.abort();
        throw new LeaseLost();
      }
      log("thread_summary_unavailable", claim, { code: result.error.code, runtime });
      return null;
    }
    const parsed = botThreadSummaryStateSchema.safeParse(result.data);
    if (!parsed.success) {
      log("thread_summary_unavailable", claim, { code: "invalid", runtime });
      return null;
    }
    const state = parsed.data;
    // The table's check keeps a stored summary valid; anything else is not shown.
    return state.summary !== null && botThreadSummaryProblem(state.summary) !== null
      ? { ...state, summary: null }
      : state;
  };
  const readSummaryRpc = () =>
    admin.rpc("get_bot_thread_summary", identity).abortSignal(rpcSignal());

  /**
   * Updates the thread summary after the answer is stored, with one model
   * call without tools, when enough older messages are not covered yet. Under
   * the lease and through the ledger like every model call. It never fails the
   * turn and never writes a message: a skip, a refusal, a timeout or an
   * unusable answer leaves the summary as it was for a later turn.
   */
  const updateThreadSummary = async (
    apiKey: string,
    state: BotThreadSummaryState | null,
    conversation: BotTurnConversation,
    noteIds: ReadonlySet<string>,
  ) => {
    const skip = (reason: string, detail: Record<string, unknown> = {}) =>
      log("thread_summary_skipped", claim, { reason, ...detail, runtime });
    try {
      const shown = conversation.firstSequence;
      if (!state || shown === null) return;
      if (conversation.uncoveredOlder < summaryLimits.minUncoveredMessages) return;
      if (budgetEndsAt - Date.now() < summaryLimits.minRemainingMs) return skip("budget");
      assertLease();
      // The member already sent another message: let its turn start now.
      const queued = await admin
        .from("bot_turns")
        .select("id")
        .eq("bot_id", claim.bot_id)
        .eq("status", "queued")
        .limit(1)
        .abortSignal(rpcSignal());
      if (queued.error) return skip("unavailable");
      if (queued.data.length) return skip("turn_queued");

      const input = await readSummaryInput(
        admin,
        claim,
        state.summary === null ? 0 : state.covers_through_sequence,
        shown,
        rpcSignal,
        new Date(),
        noteIds,
        summaryLimits,
      );
      if (!input) return skip("nothing_to_read");
      const remainingMs = budgetEndsAt - Date.now();
      if (remainingMs < summaryLimits.minRemainingMs) return skip("budget");
      const admission = await beginModelCall();
      if (!admission.allowed) return skip(admission.code);
      const callStep = step;
      const outcome = await requestBotCompletion({
        apiKey,
        model,
        messages: buildBotSummaryMessages(state.summary, input),
        tools: [],
        toolChoice: "none",
        maxTokens: summaryLimits.maxOutputTokens,
        maxResponseBytes: limits.maxResponseBytes,
        // Not aborted when the lease is lost: see `lost`.
        signal: AbortSignal.timeout(
          Math.min(summaryLimits.requestTimeoutMs, Math.max(1, budgetEndsAt - Date.now())),
        ),
        fetcher: dependencies.fetcher,
      });
      usage = addBotUsage(usage, outcome.usage);
      await recordModelCall(outcome.usage);
      // Nothing else uses this step: the call's ledger row is its only trace.
      step = callStep + 1;
      log("thread_summary_call", claim, {
        step: callStep,
        outcome: outcome.status,
        inputTokens: outcome.usage.inputTokens,
        outputTokens: outcome.usage.outputTokens,
        costUsd: outcome.usage.costUsd,
        messages: input.messages.length,
        records: input.records.length,
        runtime,
      });
      if (outcome.status !== "completed" || outcome.toolCalls.length > 0 || !outcome.content)
        return skip("no_summary");
      const text = sanitizeBotThreadSummary(outcome.content, apiKey);
      if (!text) return skip("invalid_summary");
      assertLease();
      const saved = await admin
        .rpc("save_bot_thread_summary", {
          ...identity,
          p_step: callStep,
          p_expected_revision: state.revision,
          p_covers_through_sequence: input.coversThroughSequence,
          p_summary: text,
        })
        .abortSignal(rpcSignal());
      if (saved.error) {
        if (saved.error.code === "PT409") lost.abort();
        return skip("not_saved", { code: saved.error.code });
      }
      const result = botThreadSummarySavedSchema.safeParse(saved.data);
      if (!result.success) return skip("not_saved", { code: "invalid" });
      if (result.data.status === "refused") return skip("refused", { code: result.data.code });
      log("thread_summary_saved", claim, {
        step: callStep,
        revision: result.data.revision,
        coversThroughSequence: result.data.covers_through_sequence,
        summaryChars: text.length,
        runtime,
      });
    } catch (error) {
      // A lost lease is seen by finish; anything else only skips the summary.
      skip(error instanceof LeaseLost || lost.signal.aborted ? "lease_lost" : "error", {
        code: errorCode(error),
      });
    }
  };

  try {
    const begun = await admin.rpc("begin_bot_turn", identity).abortSignal(rpcSignal());
    if (begun.error) throw new Error("Could not begin the bot turn.");
    if (begun.data === null) {
      lost.abort();
      return "lost";
    }
    const context = botTurnContextSchema.safeParse(begun.data);
    if (!context.success) throw new Error("The bot turn context was invalid.");
    // The owner's choice, then the workspace default, then the worker's.
    // Read once: the attempt keeps this model if either changes meanwhile.
    model = context.data.model ?? context.data.workspace_model ?? model;
    const rawBrief = (begun.data as { brief?: unknown }).brief ?? null;
    let brief: BotTurnBrief | null = null;
    if (rawBrief !== null) {
      quiet = true;
      const parsed = botTurnBriefSchema.safeParse(rawBrief);
      if (!parsed.success) return await finish("failed", "internal_error");
      brief = parsed.data;
    }

    // Resume after the steps earlier attempts of this turn already stored. A
    // card is the message of the step that proposed it, so it counts as a step.
    const stored = await readOwnMessages();
    let priorToolSteps = 0;
    for (const message of stored) {
      const storedStep = Number(message.payload.step);
      if (Number.isSafeInteger(storedStep) && storedStep >= step) step = storedStep + 1;
      if (message.kind === "tool_step" || message.kind === "card" || isMemoryNotice(message))
        priorToolSteps++;
    }
    // An earlier attempt already answered: finish as it would have.
    const terminal = storedTerminal(stored);
    if (terminal) return await finishAsStored(terminal);

    // An earlier attempt may have stored a new-session card and stopped before
    // starting its session: start it now, or learn how its start ended.
    const starts = new Map<number, string>();
    for (const message of stored) {
      assertLease();
      const start = await resumeNewSessionStart(
        admin,
        fence,
        message,
        lost.signal,
        context.data.workspace_id,
      );
      if (start?.kind === "stop") return await stopForTool(start.reason);
      if (start) {
        starts.set(message.sequence, start.content);
        log("new_session_start_resumed", claim, { status: start.status, runtime });
      }
    }

    // A brief reads no conversation and no thread summary: it is about one
    // session (see brief.ts).
    const summaryState = brief ? null : await readThreadSummary();
    const noteIds = new Set(context.data.notes.map((note) => note.id.toLowerCase()));
    const conversation = brief
      ? null
      : await loadConversation(
          admin,
          claim,
          context.data.member_message_sequence,
          rpcSignal,
          new Date(),
          noteIds,
          summaryState?.summary ? summaryState.covers_through_sequence : 0,
        );
    if (conversation && conversation.messages.length === 0) return await finish("succeeded");

    const cipher = context.data.encrypted_openrouter_api_key;
    if (cipher === null) return await fail("openrouter_key_missing");
    let apiKey: string;
    try {
      apiKey = decrypt(cipher).trim();
    } catch {
      return await fail("openrouter_key_unreadable");
    }
    if (!/^[\x21-\x7e]{1,4096}$/.test(apiKey)) return await fail("openrouter_key_unreadable");

    const writesAllowed = context.data.writes_allowed && !brief;
    const tools = botToolDefinitions(writesAllowed);
    const messages: BotChatMessage[] = conversation
      ? buildBotMessages(context.data, conversation.messages, new Date(), {
          proposals: turnProposals(stored, starts),
          earlier: conversation.earlier,
          recordGroups: conversation.recordGroups,
          summary: summaryState?.summary
            ? { text: summaryState.summary, writtenAt: summaryState.written_at }
            : null,
        })
      : buildBotBriefMessages(context.data, brief!, new Date());
    const maxToolSteps = brief
      ? Math.min(limits.maxToolSteps, BOT_BRIEF_LIMITS.maxToolSteps)
      : limits.maxToolSteps;
    const maxAnswerChars = brief
      ? Math.min(limits.maxAnswerChars, BOT_BRIEF_LIMITS.maxBriefChars)
      : limits.maxAnswerChars;
    let toolBudget = Math.max(0, maxToolSteps - priorToolSteps);
    // Best effort and never stored: see reply-stream.ts. Publishes nothing once
    // `lost` aborts; the stored answer below is what the thread keeps.
    const replyStream = dependencies.replyStream
      ? createBotReplyPublisher({
          transport: dependencies.replyStream,
          botId: claim.bot_id,
          turnId: fence.turnId,
          attemptId: fence.attemptId,
          apiKey,
          maxAnswerChars,
          intervalMs: limits.replyStreamIntervalMs,
          sendTimeoutMs: limits.replyStreamSendTimeoutMs,
          lost: lost.signal,
          onDropped: (droppedStep) =>
            log("reply_stream_dropped", claim, { step: droppedStep, runtime }),
        })
      : null;
    for (;;) {
      assertLease();
      if (budgetEndsAt - Date.now() <= 0) return await fail("turn_timeout");
      const admission = await beginModelCall();
      if (!admission.allowed) {
        log("model_call_refused", claim, { step, code: admission.code, runtime });
        return await fail(admission.code, {
          retry_at: admission.retryAt,
          settings: "workspace_bot_spend",
        });
      }
      const remainingMs = budgetEndsAt - Date.now();
      if (remainingMs <= 0) return await fail("turn_timeout");
      // Bounded by its own timeout only, never by the lease (see `lost`).
      const callTimedOut = AbortSignal.timeout(Math.min(limits.requestTimeoutMs, remainingMs));
      const stream: BotReplyStepStream | undefined = replyStream?.step(step);
      const outcome: BotCompletionOutcome = await requestBotCompletion({
        apiKey,
        model,
        messages,
        tools,
        toolChoice: toolBudget > 0 ? "auto" : "none",
        maxTokens: limits.maxOutputTokens,
        maxResponseBytes: limits.maxResponseBytes,
        signal: callTimedOut,
        fetcher: dependencies.fetcher,
        cacheKey: claim.bot_id,
        ...(stream ? { onContent: stream.onContent, maxStreamBytes: limits.maxStreamBytes } : {}),
      });
      // Settle the step's stream first, so the end of the answer (or the reset)
      // does not wait for the ledger. The text written is this step's answer
      // only if the call answered without tools. Neither sends once `lost` aborted.
      if (outcome.status === "completed" && outcome.toolCalls.length === 0) stream?.finish();
      else stream?.reset();
      usage = addBotUsage(usage, outcome.usage);
      await recordModelCall(outcome.usage);
      assertLease();
      log("model_call", claim, {
        step,
        outcome: outcome.status,
        inputTokens: outcome.usage.inputTokens,
        outputTokens: outcome.usage.outputTokens,
        costUsd: outcome.usage.costUsd,
        ...(outcome.status === "completed" && outcome.promptCache
          ? {
              cachedInputTokens: outcome.promptCache.readTokens,
              cacheWriteTokens: outcome.promptCache.writeTokens,
            }
          : {}),
        runtime,
      });

      if (outcome.status !== "completed") return await fail(completionFailures[outcome.status]);

      if (outcome.toolCalls.length === 0) {
        let answer = outcome.content!.replaceAll(apiKey, "[REDACTED]");
        if (answer.length > maxAnswerChars || outcome.truncated) {
          // Never cut between the halves of a surrogate pair: PostgREST refuses such text.
          const cut = answer.slice(0, maxAnswerChars).replace(/[\uD800-\uDBFF]$/, "");
          answer = `${cut.trimEnd()}\n\n…`;
        }
        await append("bot", "message", answer, {
          final: true,
          model,
          ...(brief ? { brief: botBriefMark(brief) } : {}),
        });
        // The answer is stored and shown; the summary only delays finishing.
        // A brief turn read no conversation, so it never updates the summary.
        if (conversation) await updateThreadSummary(apiKey, summaryState, conversation, noteIds);
        return await finish("succeeded");
      }
      if (toolBudget <= 0) return await fail("max_steps_exhausted");

      messages.push({ role: "assistant", content: outcome.content, tool_calls: outcome.toolCalls });
      for (const call of outcome.toolCalls) {
        if (toolBudget <= 0) {
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: botToolResultContent(JSON.stringify({ error: "step_limit_reached" })),
          });
          continue;
        }
        toolBudget--;
        assertLease();
        const result = await runBotTool(admin, fence, call, lost.signal, {
          writesAllowed,
          step,
          messageRequestId: botTurnRequestId(fence.turnId, step),
          workspaceId: context.data.workspace_id,
        });
        if (result.kind === "stop") {
          return await stopForTool(result.reason);
        }
        if (result.stored) {
          // The card is this step's message (or may be): never reuse its id.
          step++;
        } else {
          await append("bot", "tool_step", result.summary, {
            tool: call.function.name.slice(0, 64),
            arguments: result.arguments,
            status: result.status,
            ...(result.errorCode ? { error_code: result.errorCode } : {}),
          });
        }
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: botToolResultContent(result.content),
        });
      }
    }
  } catch (error) {
    if (error instanceof LeaseLost || lost.signal.aborted) {
      log("lease_lost", claim, { runtime });
      return "lost";
    }
    if (error instanceof MessageConflict) {
      log("message_conflict", claim, { runtime });
      return await finish("failed", "message_conflict").catch(() => "lost" as const);
    }
    log("internal_error", claim, { runtime, code: errorCode(error) });
    try {
      if (terminalAttempted) {
        // A final message was sent and may be stored, so a failure notice now
        // would be a second, contradictory outcome. Finish as the stored one
        // says; if it is not there or still cannot be recorded, leave the turn
        // to lease recovery, whose next attempt resumes from what is stored.
        const terminal = storedTerminal(await readOwnMessages());
        return terminal ? await finishAsStored(terminal) : "lost";
      }
      return await fail("internal_error");
    } catch {
      return "lost";
    }
  } finally {
    clearInterval(timer);
  }
}

/**
 * The newest user message linked to this turn itself, for a database whose
 * `begin_bot_turn` does not return `member_message_sequence` yet.
 */
async function ownMemberMessageSequence(admin: Admin, claim: BotTurnClaim, signal: AbortSignal) {
  const cutoff = await admin
    .from("bot_messages")
    .select("sequence")
    .eq("bot_id", claim.bot_id)
    .eq("turn_id", claim.turn_id)
    .eq("author", "user")
    .order("sequence", { ascending: false })
    .limit(1)
    .abortSignal(signal);
  if (cutoff.error) throw new Error("Could not read the bot conversation.");
  return cutoff.data[0]?.sequence ?? null;
}

const LOG_COLUMNS = "id, sequence, author, kind, body_md, payload, turn_id, created_at";

export type BotTurnConversation = BotConversation & {
  earlier: BotEarlierHistory;
  /** Messages before the window that the thread summary does not cover. */
  uncoveredOlder: number;
};

/**
 * What other turns of the bot stored after `last`, the newest member message
 * this turn answers: a turn that was still running when the member posted, or
 * the failed attempts a retry follows. One turn of a bot runs at a time, so
 * they all ended before this one began. `answering` holds this turn and the
 * turns it retries, whose failure notices are left out: they are what the
 * retry replaces. A session-event notice belongs to no turn and is not read.
 */
async function loadRowsAfterMemberMessage(
  admin: Admin,
  claim: BotTurnClaim,
  last: number,
  signal: () => AbortSignal,
) {
  const [stored, retries] = await Promise.all([
    admin
      .from("bot_messages")
      .select(LOG_COLUMNS)
      .eq("bot_id", claim.bot_id)
      .in("author", ["bot", "system"])
      .in("kind", ["message", "card", "notice"])
      .gt("sequence", last)
      .not("turn_id", "is", null)
      .neq("turn_id", claim.turn_id)
      .order("sequence", { ascending: false })
      .limit(BOT_CONTEXT_RECORD_LIMITS.maxRowsRead)
      .abortSignal(signal()),
    // Only the newest failed turn can be retried, so a chain is among the newest.
    admin
      .from("bot_turns")
      .select("id, retry_of_turn_id")
      .eq("bot_id", claim.bot_id)
      .not("retry_of_turn_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(64)
      .abortSignal(signal()),
  ]);
  if (stored.error || retries.error) throw new Error("Could not read the bot conversation.");
  const retryOf = new Map(retries.data.map((turn) => [turn.id, turn.retry_of_turn_id]));
  const answering = new Set<string>();
  for (
    let turn: string | null | undefined = claim.turn_id;
    turn && !answering.has(turn);
    turn = retryOf.get(turn)
  )
    answering.add(turn);
  return { rows: stored.data.map((row) => botLogMessageSchema.parse(row)), answering };
}

/**
 * Places what an earlier turn stored after a member message of this turn just
 * before the first of them: its reply answers what came before, and without
 * the move this turn's messages would look answered. Only the copies' order
 * changes (a position between two sequences); member messages keep theirs.
 * Briefs, session-event notices and the cards of the attempts this turn
 * retries are thread records only and stay where they happened.
 */
function placeBeforeAnswered(
  rows: readonly BotLogMessage[],
  answering: ReadonlySet<string>,
  last: number,
): BotLogMessage[] {
  const first = Math.min(
    last,
    ...rows
      .filter((row) => row.author === "user" && row.turn_id && answering.has(row.turn_id))
      .map((row) => row.sequence),
  );
  const moved = rows
    .filter(
      (row) =>
        row.author !== "user" &&
        row.sequence > first &&
        row.turn_id !== null &&
        !answering.has(row.turn_id) &&
        !parseBotBrief(row.payload),
    )
    .sort((left, right) => left.sequence - right.sequence);
  const position = new Map(
    moved.map((row, index) => [row, first - 1 + (index + 1) / (moved.length + 1)]),
  );
  return rows.map((row) => ({ ...row, sequence: position.get(row) ?? row.sequence }));
}

/**
 * The turn's conversation: user and bot messages up to the newest member
 * message this turn answers (`begin_bot_turn`'s `member_message_sequence`,
 * which follows a retry to the failed turn's messages), and the cards and
 * notices between them as thread records. What earlier turns stored after
 * that message is read too, and placed before the messages this turn answers.
 * Member messages posted later belong to the bot's next queued turn; this
 * turn's own cards are `turnProposals`. A card's outcome is read without the cutoff: it is the
 * card's current state, and a resolution never queues a turn of its own. A
 * turn that answers no member message reads to the end. All reads are the
 * bot's own log by `bot_id`; nothing here reads session data.
 */
async function loadConversation(
  admin: Admin,
  claim: BotTurnClaim,
  memberMessageSequence: number | null | undefined,
  signal: () => AbortSignal,
  now: Date,
  currentNoteIds: ReadonlySet<string>,
  summaryCovers = 0,
): Promise<BotTurnConversation> {
  const last =
    memberMessageSequence === undefined
      ? await ownMemberMessageSequence(admin, claim, signal())
      : memberMessageSequence;
  let query = admin
    .from("bot_messages")
    .select(LOG_COLUMNS)
    .eq("bot_id", claim.bot_id)
    .eq("kind", "message")
    .in("author", ["user", "bot"]);
  if (last !== null) query = query.lte("sequence", last);
  const window = await query
    .order("sequence", { ascending: false })
    .limit(BOT_TURN_LIMITS.maxContextMessages)
    .abortSignal(signal());
  if (window.error) throw new Error("Could not read the bot conversation.");
  const read: BotLogMessage[] = window.data.map((row) => botLogMessageSchema.parse(row));
  const isBrief = (row: BotLogMessage) => row.author === "bot" && parseBotBrief(row.payload);
  const empty = { messages: [], recordGroups: [], firstSequence: null, recordsLeftOut: 0 };
  if (read.every(isBrief))
    return { ...empty, earlier: { messages: 0, records: 0, summarized: 0 }, uncoveredOlder: 0 };

  // Cards and notices from the oldest message read up to the cutoff, newest first.
  const oldest = Math.min(...read.map((row) => row.sequence));
  let recordQuery = admin
    .from("bot_messages")
    .select(LOG_COLUMNS)
    .eq("bot_id", claim.bot_id)
    .in("kind", ["card", "notice"])
    .gte("sequence", oldest);
  if (last !== null) recordQuery = recordQuery.lte("sequence", last);
  const recordRows = await recordQuery
    .order("sequence", { ascending: false })
    .limit(BOT_CONTEXT_RECORD_LIMITS.maxRowsRead)
    .abortSignal(signal());
  if (recordRows.error) throw new Error("Could not read the bot conversation.");
  let log = [...read, ...recordRows.data.map((row) => botLogMessageSchema.parse(row))];
  const storedSequence = new Map<BotLogMessage["id"], number>();
  if (last !== null) {
    const { rows: later, answering } = await loadRowsAfterMemberMessage(admin, claim, last, signal);
    // The turn that owns the message is one this turn retries, or this turn.
    const owner = read.find((row) => row.sequence === last)?.turn_id;
    if (owner) answering.add(owner);
    log.push(
      ...later.filter(
        (row) => !(row.turn_id && answering.has(row.turn_id) && row.payload.final === true),
      ),
    );
    for (const row of log) storedSequence.set(row.id, row.sequence);
    log = placeBeforeAnswered(log, answering, last);
  }
  // Briefs answered no member message and were written from session data:
  // they are thread records, not assistant turns.
  const rows = log.filter((row) => row.kind === "message" && !isBrief(row));

  const records = await contextRecords(
    admin,
    claim,
    log.filter((row) => row.kind !== "message" || isBrief(row)),
    signal,
    now,
    currentNoteIds,
  );
  // The images of the member messages this turn answers go to the model as
  // image parts; older ones (and any that cannot be read) as placeholders.
  const images = await loadAnsweredImageParts(admin, claim.bot_id, rows, signal());
  const conversation = selectContextWindow(rows, records, images);

  // How many older messages the model cannot see; counted only when some may exist.
  let earlierMessages = 0;
  const shown = conversation.firstSequence;
  if (shown !== null && (read.length >= BOT_TURN_LIMITS.maxContextMessages || shown > oldest)) {
    const counted = await admin
      .from("bot_messages")
      .select("id", { count: "exact", head: true })
      .eq("bot_id", claim.bot_id)
      .eq("kind", "message")
      .in("author", ["user", "bot"])
      .lt("sequence", shown)
      .abortSignal(signal());
    if (counted.error || counted.count === null)
      throw new Error("Could not read the bot conversation.");
    earlierMessages = counted.count;
  }
  // Of those, the ones the thread summary does not cover yet.
  let uncoveredOlder = earlierMessages;
  if (shown !== null && earlierMessages > 0 && summaryCovers > 0) {
    if (summaryCovers >= shown - 1) {
      uncoveredOlder = 0;
    } else {
      const uncovered = await admin
        .from("bot_messages")
        .select("id", { count: "exact", head: true })
        .eq("bot_id", claim.bot_id)
        .eq("kind", "message")
        .in("author", ["user", "bot"])
        .gt("sequence", summaryCovers)
        .lt("sequence", shown)
        .abortSignal(signal());
      if (uncovered.error || uncovered.count === null)
        throw new Error("Could not read the bot conversation.");
      uncoveredOlder = Math.min(uncovered.count, earlierMessages);
    }
  }
  // An earlier turn's reply is placed before the window but stored after its
  // start, so the counts by stored sequence miss it.
  const placedEarlier =
    shown === null
      ? 0
      : rows.filter(
          (row) =>
            row.author !== "system" &&
            row.sequence < shown &&
            (storedSequence.get(row.id) ?? row.sequence) > shown,
        ).length;
  return {
    ...conversation,
    earlier: {
      messages: earlierMessages + placedEarlier,
      records: conversation.recordsLeftOut,
      summarized: earlierMessages - uncoveredOlder,
    },
    uncoveredOlder,
  };
}

/**
 * Thread records from card and notice rows: each card's outcome is its
 * `card_resolved` notice, read by the card's resolution request id without
 * a cutoff (it is the card's current state).
 */
async function contextRecords(
  admin: Admin,
  claim: BotTurnClaim,
  logRecords: readonly BotLogMessage[],
  signal: () => AbortSignal,
  now: Date,
  currentNoteIds: ReadonlySet<string>,
): Promise<BotContextRecord[]> {
  const resolutionIds = logRecords.flatMap((row) =>
    row.turn_id === claim.turn_id ? [] : (cardResolutionRequestId(row) ?? []),
  );
  let resolutionRows: BotLogMessage[] = [];
  if (resolutionIds.length) {
    const resolved = await admin
      .from("bot_messages")
      .select(LOG_COLUMNS)
      .eq("bot_id", claim.bot_id)
      .eq("author", "system")
      .eq("kind", "notice")
      .in("request_id", resolutionIds)
      .limit(resolutionIds.length)
      .abortSignal(signal());
    if (resolved.error) throw new Error("Could not read the bot conversation.");
    resolutionRows = resolved.data.map((row) => botLogMessageSchema.parse(row));
  }
  return buildBotContextRecords(
    logRecords,
    cardResolutionsById(resolutionRows),
    claim.turn_id,
    now,
    currentNoteIds,
  );
}

/**
 * What the next summary call reads: the oldest messages after what the
 * summary covers (`covers`) and before the turn's window (`shown`), within
 * the call's bounds, and the thread records of that range. Null when there
 * is nothing to read. All reads are the bot's own log by `bot_id`.
 */
async function readSummaryInput(
  admin: Admin,
  claim: BotTurnClaim,
  covers: number,
  shown: number,
  signal: () => AbortSignal,
  now: Date,
  currentNoteIds: ReadonlySet<string>,
  limits: BotThreadSummaryLimits,
) {
  const older = await admin
    .from("bot_messages")
    .select(LOG_COLUMNS)
    .eq("bot_id", claim.bot_id)
    .eq("kind", "message")
    .in("author", ["user", "bot"])
    .gt("sequence", covers)
    .lt("sequence", shown)
    .order("sequence", { ascending: true })
    .limit(limits.maxInputMessages)
    .abortSignal(signal());
  if (older.error) throw new Error("Could not read the bot conversation.");
  const rows = older.data.map((row) => botLogMessageSchema.parse(row));
  const range = selectSummaryInput(rows, [], limits);
  if (!range) return null;
  const recordRows = await admin
    .from("bot_messages")
    .select(LOG_COLUMNS)
    .eq("bot_id", claim.bot_id)
    .in("kind", ["card", "notice"])
    .gt("sequence", covers)
    .lte("sequence", range.coversThroughSequence)
    .order("sequence", { ascending: false })
    .limit(BOT_CONTEXT_RECORD_LIMITS.maxRowsRead)
    .abortSignal(signal());
  if (recordRows.error) throw new Error("Could not read the bot conversation.");
  const records = await contextRecords(
    admin,
    claim,
    recordRows.data.map((row) => botLogMessageSchema.parse(row)),
    signal,
    now,
    currentNoteIds,
  );
  return selectSummaryInput(rows, records, limits);
}

/**
 * Whether a claim probe has work: a queued turn, or a running turn whose lease
 * expired. `claim_bot_turn` recovers expired leases before it claims and is the
 * only caller of that recovery, so a runtime that probes only while a turn is
 * queued must also probe for an abandoned running turn. `error` is set when
 * either read failed.
 */
export async function findBotTurnWork(admin: Admin, now: Date = new Date()) {
  const [queued, expired] = await Promise.all([
    admin.from("bot_turns").select("id").eq("status", "queued").limit(1),
    admin
      .from("bot_turns")
      .select("id")
      .eq("status", "running")
      .lte("lease_expires_at", now.toISOString())
      .limit(1),
  ]);
  return {
    queued: Boolean(queued.data?.length),
    expired: Boolean(expired.data?.length),
    error: queued.error ?? expired.error ?? null,
  };
}

/**
 * Claims the oldest ready bot turn and runs it. Returns false when nothing was
 * ready. `onClaimed` runs right after a claim, so a caller can look for more
 * work while this turn runs.
 */
export async function drainBotTurns(
  admin: Admin,
  runtime: BotWorkerRuntime,
  options: BotTurnDependencies & { onClaimed?: () => void } = {},
): Promise<boolean> {
  const model = options.model ?? resolveBotModel();
  const { data, error } = await admin
    .rpc("claim_bot_turn")
    .abortSignal(AbortSignal.timeout(BOT_TURN_LIMITS.rpcTimeoutMs));
  if (error) throw new Error("Could not claim a bot turn.");
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return false;
  const claim = botTurnClaimSchema.safeParse(row);
  if (!claim.success) throw new Error("The bot turn claim was invalid.");
  options.onClaimed?.();
  await runClaimedBotTurn(admin, claim.data, runtime, { ...options, model });
  return true;
}
