import { NextResponse } from "next/server";

import { agentRunActionParamsSchema, agentRunActionSchema } from "@/features/wallie/contracts";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export type AgentRunActionContext = { params: Promise<{ runId: string }> };

/** Validate a retry or cancel request, then check workspace access and the run rate limit. */
export async function resolveAgentRunAction(
  request: Request,
  params: AgentRunActionContext["params"],
  invalidMessage: string,
) {
  const refuse = (error: string, status: number) =>
    ({ ok: false, response: NextResponse.json({ error }, { status }) }) as const;
  const [payload, rawParams] = await Promise.all([request.json().catch(() => null), params]);
  const parsedBody = agentRunActionSchema.safeParse(payload);
  const parsedParams = agentRunActionParamsSchema.safeParse(rawParams);
  if (!parsedBody.success || !parsedParams.success) {
    const firstIssue = parsedBody.error?.issues[0] ?? parsedParams.error?.issues[0];
    return refuse(firstIssue?.message ?? invalidMessage, 400);
  }

  const access = await requireWorkspaceAccessById(parsedBody.data.workspaceId);
  if (!access.ok) return refuse(access.error, access.status);

  const { user, workspace } = access.context;
  const gated = await enforceRateLimit("agentRuns", `${workspace.id}:${user.id}`);
  if (gated.response) return { ok: false, response: gated.response } as const;
  return { ok: true, access: access.context, runId: parsedParams.data.runId } as const;
}
