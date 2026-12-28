import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";

import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";
import type { AgentOutputSafety } from "@/lib/agent-runner/safety";
import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import { isFactoryDefinitionText } from "@/lib/factory-definitions/text";
import { workflowNodeIdSchema } from "@/lib/factory-definitions/workflow-schema";
import { untrustedPromptValue, verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";

import type { WorkflowOccurrencePin } from "./deterministic-command";
import { openRouterForemanModelId } from "./foreman-provider-route";
import { unavailableForemanUsage, type ForemanInferenceProvider } from "./foreman-runtime";

export type ForemanProviderOutcome = Awaited<ReturnType<ForemanInferenceProvider>>;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const boundedText = (max: number) => z.string().max(max).refine(isFactoryDefinitionText);

/** The fresh ticket the service-only begin RPC issues, apart from its provider route and model. */
const issuanceFields = {
  status: z.literal("issued"),
  foremanRunId: z.string().uuid(),
  issueId: z.string().uuid(),
  rootSessionId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  factoryId: z.string().uuid(),
  routeOccurrenceId: z.string().uuid(),
  routeNodeId: workflowNodeIdSchema,
  workflowDigest: sha256,
  executionGeneration: z.number().int().safe().positive(),
  promptRevisionId: z.string().uuid(),
  promptSha256: sha256,
  promptMd: boundedText(40_000),
  encryptedCredential: z.string().min(1).max(8192),
  reservedTokens: z.number().int().safe().positive(),
  reservedCostUsd: z.number().finite().positive(),
  maxInputBytes: z.number().int().safe().positive().max(49_152),
  maxOutputTokens: z.number().int().safe().positive().max(4096),
  deadlineAt: z.string().datetime({ offset: true }),
  parentSessionId: z.string().uuid(),
  sourceCheckpointRunId: z.string().uuid().nullable(),
  title: boundedText(400),
  taskPromptMd: boundedText(24_000),
  allowedDestinationIds: z.array(workflowNodeIdSchema).max(128),
  offeredChildren: z
    .array(
      z.strictObject({
        childRef: z.string().regex(/^child-[a-f0-9-]{36}$/),
        childSessionId: z.string().uuid(),
        targetOccurrenceId: z.string().uuid(),
        phaseStatus: z.string().min(1).max(64),
      }),
    )
    .max(16),
};

// The database names the profile's agent provider; which inference API serves
// it is decided here, never in SQL.
export const openAiForemanIssuanceSchema = z.strictObject({
  ...issuanceFields,
  agentProvider: z.literal("codex"),
  model: z.string().regex(/^[a-z][a-z0-9._-]{0,199}$/),
});

export const openRouterForemanIssuanceSchema = z.strictObject({
  ...issuanceFields,
  agentProvider: z.literal("opencode"),
  // The profile's OpenCode model reference, `openrouter/<author>/<model>`.
  model: z.string().refine((model) => openRouterForemanModelId(model) !== null),
});

export const foremanIssuanceSchema = z.union([
  openRouterForemanIssuanceSchema,
  openAiForemanIssuanceSchema,
]);

export type ForemanIssuance = z.output<typeof foremanIssuanceSchema>;

/** The inference API an issued ticket's profile selects. */
export function foremanIssuanceRoute(ticket: Pick<ForemanIssuance, "agentProvider">) {
  return ticket.agentProvider === "opencode" ? "openrouter" : "openai";
}

export type ForemanReadOnlyPermit = Pick<
  ForemanIssuance,
  | "model"
  | "encryptedCredential"
  | "reservedTokens"
  | "reservedCostUsd"
  | "maxInputBytes"
  | "maxOutputTokens"
  | "deadlineAt"
>;

export type ForemanReadOnlyInference = (
  request: Pick<Parameters<ForemanInferenceProvider>[0], "messages" | "maxOutputTokens" | "signal">,
) => Promise<ForemanProviderOutcome>;

export function blockedForeman(
  code: "provider_unavailable" | "timeout" | "budget_exhausted" = "provider_unavailable",
  usage = unavailableForemanUsage,
  providerReceiptId?: string,
): ForemanProviderOutcome {
  return { status: "blocked", code, usage, ...(providerReceiptId ? { providerReceiptId } : {}) };
}

/** Whether an answer is plan JSON that carries no secret, as the provider sent it or decoded. */
export function isDisclosableForemanPlan(text: string, raw: string, secrets: AgentOutputSafety) {
  const plan = parseFactoryDefinitionJson(text);
  if (!plan.ok || secrets.redact(raw) !== raw) return false;
  const decoded = JSON.stringify(plan.value);
  return secrets.redact(decoded) === decoded && redactRunSensitiveText(decoded) === decoded;
}

/** Bind a provider transport to one issued ticket: only the exact pinned request may reach it. */
export function bindIssuedForemanTicket(
  ticket: ForemanIssuance,
  pin: WorkflowOccurrencePin,
  infer: ForemanReadOnlyInference,
): ForemanInferenceProvider {
  if (
    ticket.rootSessionId !== pin.p_root_session_id ||
    ticket.workspaceId !== pin.p_workspace_id ||
    ticket.factoryId !== pin.p_factory_id ||
    ticket.routeOccurrenceId !== pin.occurrenceId ||
    ticket.routeNodeId !== pin.nodeId ||
    ticket.workflowDigest !== pin.workflowDigest ||
    ticket.executionGeneration !== pin.p_expected_generation ||
    ticket.maxOutputTokens > ticket.reservedTokens ||
    createHash("sha256").update(ticket.promptMd, "utf8").digest("hex") !== ticket.promptSha256
  ) {
    return async () => blockedForeman();
  }

  const userMessage = [
    verifyPromptBoundary(untrustedPromptValue("session.title", ticket.title)),
    verifyPromptBoundary(untrustedPromptValue("session.prompt", ticket.taskPromptMd)),
    verifyPromptBoundary(
      untrustedPromptValue(
        "foreman.context",
        JSON.stringify({
          destinations: ticket.allowedDestinationIds,
          children: ticket.offeredChildren.map(({ childRef, phaseStatus }) => ({
            ref: childRef,
            progress: phaseStatus,
          })),
        }),
      ),
    ),
  ].join("\n\n");

  return async (request) => {
    const [system, user] = request.messages;
    if (
      request.profile.providerRoute !== foremanIssuanceRoute(ticket) ||
      request.profile.modelId !== ticket.model ||
      request.profile.encryptedCredential !== ticket.encryptedCredential ||
      request.toolChoice !== "none" ||
      !Number.isSafeInteger(request.maxOutputTokens) ||
      request.maxOutputTokens <= 0 ||
      request.maxOutputTokens > ticket.maxOutputTokens ||
      request.messages.length !== 2 ||
      system?.role !== "system" ||
      // The runtime adds Wallie’s trusted protocol before the frozen approved prompt.
      !system.content.endsWith(`\n\n${ticket.promptMd}`) ||
      user?.role !== "user" ||
      user.content !== userMessage
    ) {
      return blockedForeman();
    }
    return infer(request);
  };
}

/** Read one bounded, complete JSON body, or null. */
export async function readForemanProviderJson(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const length = response.headers.get("content-length");
  if (
    signal.aborted ||
    !response.ok ||
    contentType !== "application/json" ||
    !response.body ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
  ) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }

  const reader = response.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let text = "";
  let bytes = 0;
  let complete = false;
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done && !signal.aborted) {
        complete = true;
        const parsed = parseFactoryDefinitionJson(text + decoder.decode());
        return parsed.ok ? parsed.value : null;
      }
      if (chunk.done) return null;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) return null;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return null;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}
