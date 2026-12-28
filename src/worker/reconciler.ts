import type { SupabaseClient } from "@supabase/supabase-js";

import { classifyLinearStatus, linearStatusRoutingName } from "@/lib/linear-routing/contracts";
import {
  fetchLinearStateObservations,
  LinearRateLimitedError,
  type LinearStateObservation,
} from "@/lib/linear-routing/observations";
import {
  linearRoutingForFactory,
  loadLinearRoutingSnapshot,
  recordObservedLinearStatuses,
  type LinearRoutingSnapshot,
} from "@/lib/linear-routing/server";
import { cleanupSessionWorkReceipt } from "@/lib/pipeline/cancel";
import { decryptSecretValue } from "@/lib/secrets/crypto";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { resolveQueuedRunConfig } from "@/lib/wallie/service";
import { redactedLogError } from "@/lib/worker/log-error";

type AdminClient = SupabaseClient<Database>;
type LinkedSession = Pick<
  Tables<"sessions">,
  | "id"
  | "workspace_id"
  | "factory_id"
  | "linear_issue_id"
  | "updated_at"
  | "phase_status"
  | "execution_exhausted_at"
>;
type Cursor = { after_session_id: string | null; generation: number };
type IssueObservations = Map<string, LinearStateObservation | null>;

const PAGE_SIZE = 50;
const CONCURRENT_LIFECYCLE_WORKSPACES = 5;
const CONCURRENT_AUTOMATION_WORKSPACES = 5;

export interface ReconcileResult {
  checked: number;
  canceled: number;
  rateLimited: boolean;
  incomplete?: true;
  skipped?: true;
}
export interface ReconcileOptions {
  workspaceId?: string;
}

async function readAutomationCursor(
  admin: AdminClient,
  workspaceId: string,
): Promise<Cursor | null> {
  const { data, error } = await admin.rpc("read_linear_automation_span_cursor", {
    p_workspace_id: workspaceId,
  });
  if (error || !data?.[0]) {
    console.error("[reconciler] failed to read Linear automation cursor", {
      error: error?.message,
    });
    return null;
  }
  return data[0];
}

function linearSpanPayload(
  sessionId: string,
  linkedIssueId: string,
  observation: LinearStateObservation,
) {
  return {
    sessionId,
    linkedIssueId,
    issueId: observation.issueId,
    spanId: observation.spanId,
    startedAt: observation.startedAt,
    issueUpdatedAt: observation.issueUpdatedAt,
    stateId: observation.stateId,
    teamId: observation.teamId,
    projectId: observation.projectId,
  };
}

async function commitAutomationPage(
  admin: AdminClient,
  progress: Cursor,
  sessions: LinkedSession[],
  observations: IssueObservations,
  workspaceId: string,
): Promise<Cursor | null> {
  const links = sessions.flatMap((session) =>
    session.linear_issue_id
      ? [{ sessionId: session.id, linkedIssueId: session.linear_issue_id }]
      : [],
  );
  const spans = links.flatMap(({ sessionId, linkedIssueId }) => {
    const observation = observations.get(linkedIssueId);
    return observation ? [linearSpanPayload(sessionId, linkedIssueId, observation)] : [];
  });
  const { data, error } = await admin.rpc("commit_linear_automation_span_page", {
    p_expected_generation: progress.generation,
    p_session_links: links,
    p_observations: spans,
    p_workspace_id: workspaceId,
  });
  if (error || !data?.[0]) {
    if (error?.code !== "PT409") {
      console.error("[reconciler] failed to commit Linear automation page", {
        error: error?.message,
      });
    }
    return null;
  }
  return data[0];
}

function canArchiveLinearSession(route: ReturnType<typeof classifyLinearStatus>["route"]) {
  return route === "canceled" || route === "done";
}

async function routeLinkedSessions(
  admin: AdminClient,
  workspaceId: string,
  sessions: LinkedSession[],
  observations: IssueObservations,
  routing: LinearRoutingSnapshot,
  result: ReconcileResult,
  requireCleanup: boolean,
) {
  try {
    await recordObservedLinearStatuses(admin, workspaceId, routing, observations.values());
  } catch (error) {
    // The next sweep records them. Sessions still follow their current status.
    result.incomplete = true;
    console.error("[reconciler] failed to record Linear statuses", {
      error: redactedLogError(error),
      workspaceId,
    });
  }
  const missingStage: string[] = [];
  for (const session of sessions) {
    const observation = session.linear_issue_id
      ? observations.get(session.linear_issue_id)
      : undefined;
    if (!observation || !session.linear_issue_id) {
      result.incomplete = true;
      continue;
    }
    result.checked++;
    try {
      // Status mappings are workspace-level; rework/landing targets belong to
      // the session's factory.
      const factoryRouting = linearRoutingForFactory(routing, session.factory_id);
      // A status renamed in Linear keeps the action of its earlier name.
      const statusName = linearStatusRoutingName(
        observation.statusName,
        routing.observedStatuses.get(observation.stateId)?.mappedNames ?? [],
        factoryRouting.config,
      );
      const classification = classifyLinearStatus(statusName, factoryRouting.config);
      const repairRequired =
        classification.action === "rework" ||
        (classification.action === "start_or_continue" &&
          ["in_progress", "rejected"].includes(session.phase_status));
      // Exhausted repair work is already terminal. Other state changes still reconcile.
      if (session.execution_exhausted_at && repairRequired) continue;
      const needsRun = repairRequired || classification.action === "land";
      // Rework and land move the session to their configured stage; other runs
      // continue the current stage. Stamp the runtime of the stage that runs.
      const routeStageId =
        classification.action === "rework"
          ? factoryRouting.stageIds?.rework
          : classification.action === "land"
            ? factoryRouting.stageIds?.land
            : null;
      const run = needsRun
        ? await resolveQueuedRunConfig(admin, session, {
            ...(routeStageId
              ? { stage: { stageId: routeStageId } }
              : classification.action === "rework" || classification.action === "land"
                ? { stage: { stageSlug: classification.stageSlug } }
                : {}),
          })
        : null;
      const { data, error } = await admin.rpc("apply_observed_linear_session_transition", {
        p_workspace_id: workspaceId,
        p_observation: linearSpanPayload(session.id, session.linear_issue_id, observation),
        p_expected_session_updated_at: session.updated_at,
        p_expected_routing_updated_at: routing.updatedAt,
        p_status_name: statusName,
        p_retain_terminal_span: canArchiveLinearSession(classification.route),
        p_agent_model_provider: run?.modelProvider,
        p_agent_model_name: run?.modelName,
        p_run_type: run?.runType,
      });
      if (error) throw error;
      const receipt = data?.[0];
      if (!receipt) throw new Error("Linear transition returned no receipt.");
      if (receipt.outcome === "stale") continue;
      if (receipt.outcome === "archived") result.canceled++;
      if (receipt.outcome === "missing_stage") missingStage.push(session.id);
      await cleanupSessionWorkReceipt(admin, {
        receipt,
        workspaceId,
        reason: `Linear issue moved to "${observation.statusName}".`,
        ...(requireCleanup ? { requireCleanup: true } : {}),
      });
    } catch (error) {
      result.incomplete = true;
      console.error("[reconciler] failed to apply Linear route", {
        error: redactedLogError(error),
        sessionId: session.id,
      });
    }
  }
  if (missingStage.length) {
    console.warn("[reconciler] a Linear route names a stage that these sessions do not have", {
      sessionIds: missingStage,
      workspaceId,
    });
  }
}

async function loadLinkedSessionPage(
  admin: AdminClient,
  after: string | null,
  workspaceId?: string,
) {
  let query = admin
    .from("sessions")
    .select(
      "id, workspace_id, factory_id, linear_issue_id, updated_at, phase_status, execution_exhausted_at",
    )
    .neq("linear_issue_id", "")
    .is("archived_at", null)
    .in("phase_status", ["in_progress", "awaiting_review", "approved", "rejected"])
    .order("id", { ascending: true })
    .limit(PAGE_SIZE);
  if (workspaceId) query = query.eq("workspace_id", workspaceId);
  if (after) query = query.gt("id", after);
  const { data, error } = await query;
  if (error) {
    console.error("[reconciler] failed to fetch sessions", { error: error.message });
    return null;
  }
  return data ?? [];
}

function groupLinkedSessions(sessions: LinkedSession[]) {
  const groups = new Map<string, LinkedSession[]>();
  for (const session of sessions) {
    const group = groups.get(session.workspace_id);
    if (group) group.push(session);
    else groups.set(session.workspace_id, [session]);
  }
  return groups;
}

async function forEachWorkspace<T>(
  workspaces: ReadonlyMap<string, T>,
  work: (workspaceId: string, item: T) => Promise<void>,
  result: ReconcileResult,
) {
  const pending = workspaces.entries();
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENT_LIFECYCLE_WORKSPACES, workspaces.size) }, async () => {
      for (const [workspaceId, item] of pending) {
        try {
          await work(workspaceId, item);
        } catch (error) {
          result.incomplete = true;
          console.error("[reconciler] failed to reconcile Linear workspace", {
            error: redactedLogError(error),
            workspaceId,
          });
        }
      }
    }),
  );
}

async function observeWorkspace(
  workspaceId: string,
  sessions: LinkedSession[],
  apiKey: string | undefined,
  throttled: Set<string>,
  result: ReconcileResult,
  observed: IssueObservations = new Map(),
): Promise<IssueObservations | null> {
  if (throttled.has(workspaceId)) return null;
  if (!apiKey) return new Map();
  const issueIds = [...new Set(sessions.flatMap((session) => session.linear_issue_id ?? []))];
  const missing = issueIds.filter((id) => !observed.has(id));
  try {
    const fetched = missing.length
      ? await fetchLinearStateObservations(apiKey, missing)
      : new Map<string, LinearStateObservation>();
    return new Map(issueIds.map((id) => [id, observed.get(id) ?? fetched.get(id) ?? null]));
  } catch (error) {
    if (error instanceof LinearRateLimitedError) {
      throttled.add(workspaceId);
    } else {
      result.incomplete = true;
      console.error("[reconciler] failed to observe Linear workspace", {
        error: redactedLogError(error),
        workspaceId,
      });
    }
    return null;
  }
}

async function advanceWorkspaceAutomation(
  admin: AdminClient,
  workspaceId: string,
  progress: Cursor,
  apiKey: string | undefined,
  throttled: Set<string>,
  result: ReconcileResult,
  observed?: IssueObservations,
): Promise<Cursor | null> {
  const sessions = await loadLinkedSessionPage(admin, progress.after_session_id, workspaceId);
  if (!sessions) {
    result.incomplete = true;
    return null;
  }
  if (!sessions.length && !progress.after_session_id) return null;
  const observations = await observeWorkspace(
    workspaceId,
    sessions,
    apiKey,
    throttled,
    result,
    observed,
  );
  if (!observations || throttled.has(workspaceId)) return null;
  const next = await commitAutomationPage(admin, progress, sessions, observations, workspaceId);
  if (!next) result.incomplete = true;
  return next?.after_session_id ? next : null;
}

/** Sweep lifecycle links from the beginning and resume automation per workspace. */
export async function reconcileLinearState(
  admin: AdminClient,
  options: ReconcileOptions = {},
): Promise<ReconcileResult> {
  const { workspaceId } = options;
  const result: ReconcileResult = { checked: 0, canceled: 0, rateLimited: false };
  const throttled = new Set<string>();
  const scheduledAutomation = new Set<string>();
  const queuedAutomation = new Map<string, Cursor | null>();
  const activeAutomation = new Set<Promise<void>>();

  function startAutomation(
    scope: string,
    savedProgress: Cursor | null,
    recent?: { apiKey: string | undefined; observations: IssueObservations | null },
  ) {
    const task = (async () => {
      if (throttled.has(scope)) return;
      const progress = savedProgress ?? (await readAutomationCursor(admin, scope));
      if (!progress) {
        result.incomplete = true;
        return;
      }
      const apiKeys = recent ? undefined : await loadLinearApiKeys(admin, [scope]);
      const apiKey = recent ? recent.apiKey : apiKeys?.get(scope);
      if (apiKeys === null || apiKey === null) {
        result.incomplete = true;
        return;
      }
      if (throttled.has(scope)) return;
      const next = await advanceWorkspaceAutomation(
        admin,
        scope,
        progress,
        apiKey,
        throttled,
        result,
        recent?.observations ?? undefined,
      );
      if (next) queuedAutomation.set(scope, next);
    })()
      .catch((error) => {
        result.incomplete = true;
        console.error("[reconciler] failed to advance Linear automation workspace", {
          error: redactedLogError(error),
          workspaceId: scope,
        });
      })
      .finally(() => {
        activeAutomation.delete(task);
        const next = queuedAutomation.entries().next();
        if (!next.done) {
          const [scope, progress] = next.value;
          queuedAutomation.delete(scope);
          startAutomation(scope, progress);
        }
      });
    activeAutomation.add(task);
  }

  function scheduleAutomation(
    scope: string,
    recent?: { apiKey: string | undefined; observations: IssueObservations | null },
  ) {
    if (scheduledAutomation.has(scope) || throttled.has(scope)) return;
    scheduledAutomation.add(scope);
    if (activeAutomation.size < CONCURRENT_AUTOMATION_WORKSPACES) {
      startAutomation(scope, null, recent);
    } else {
      queuedAutomation.set(scope, null);
    }
  }

  try {
    let lifecycleAfter: string | null = null;
    for (;;) {
      const sessions = await loadLinkedSessionPage(admin, lifecycleAfter, workspaceId);
      if (!sessions) {
        result.incomplete = true;
        break;
      }
      if (!sessions.length) break;
      const workspaces = groupLinkedSessions(sessions);
      const apiKeys = await loadLinearApiKeys(admin, [...workspaces.keys()]);
      if (!apiKeys) {
        result.incomplete = true;
      } else {
        await forEachWorkspace(
          workspaces,
          async (scope, linked) => {
            const apiKey = apiKeys.get(scope);
            if (apiKey === null) {
              result.incomplete = true;
              return;
            }
            if (throttled.has(scope)) return;
            if (!apiKey) result.skipped = true;
            const routing = apiKey
              ? await loadLinearRoutingSnapshot(admin, scope).catch((error: unknown) => {
                  result.incomplete = true;
                  console.error("[reconciler] failed to load Linear routing", {
                    error: redactedLogError(error),
                    workspaceId: scope,
                  });
                  return null;
                })
              : null;
            const fresh = routing
              ? await observeWorkspace(scope, linked, apiKey, throttled, result)
              : null;
            scheduleAutomation(scope, { apiKey, observations: fresh });
            if (routing && fresh?.size) {
              await routeLinkedSessions(
                admin,
                scope,
                linked,
                fresh,
                routing,
                result,
                !!workspaceId,
              );
            }
          },
          result,
        );
      }
      if (sessions.length < PAGE_SIZE) break;
      lifecycleAfter = sessions.at(-1)!.id;
    }

    // A scoped sweep can reset an exhausted cursor after its final link was archived.
    if (workspaceId) scheduleAutomation(workspaceId);
  } finally {
    // Automation retries do not occupy a lifecycle slot. Drain before returning
    // so the worker owns every persistence operation started by this sweep.
    while (activeAutomation.size) await Promise.race(activeAutomation);
  }

  result.rateLimited = throttled.size > 0;
  return result;
}

async function loadLinearApiKeys(
  admin: AdminClient,
  workspaceIds: string[],
): Promise<Map<string, string | null> | null> {
  const result = new Map<string, string | null>();
  const { data, error } = await admin
    .from("workspace_secrets")
    .select("workspace_id, encrypted_value")
    .in("workspace_id", workspaceIds)
    .eq("key", "LINEAR_API_KEY");

  if (error) {
    console.error("[reconciler] failed to load Linear API keys", { error: error.message });
    return null;
  }

  for (const row of data ?? []) {
    try {
      result.set(row.workspace_id, decryptSecretValue(row.encrypted_value));
    } catch {
      result.set(row.workspace_id, null);
      console.error("[reconciler] failed to decrypt Linear API key", {
        workspaceId: row.workspace_id,
      });
    }
  }
  return result;
}
