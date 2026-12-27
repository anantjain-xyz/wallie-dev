import { NextResponse } from "next/server";

import {
  agentRunActionParamsSchema,
  agentRunActionSchema,
  type AgentRunActionResponse,
} from "@/features/wallie/contracts";
import { enforceRateLimit } from "@/lib/rate-limit";
import { loadAttemptOrdinalForRun } from "@/features/wallie/server";
import { buildAgentRunActionErrorResponse, buildAgentRunActionResponse } from "@/lib/wallie/http";
import { retryWallieRun } from "@/lib/wallie/service";
import { wakeWorkerAfterResponse } from "@/lib/worker/wake-after-response";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type RetryAgentRunRouteProps = {
  params: Promise<{
    runId: string;
  }>;
};

export async function POST(request: Request, { params }: RetryAgentRunRouteProps) {
  const [payload, rawParams] = await Promise.all([request.json().catch(() => null), params]);
  const parsedBody = agentRunActionSchema.safeParse(payload);
  const parsedParams = agentRunActionParamsSchema.safeParse(rawParams);

  if (!parsedBody.success || !parsedParams.success) {
    const firstIssue = parsedBody.error?.issues[0] ?? parsedParams.error?.issues[0];

    return NextResponse.json(
      {
        error: firstIssue?.message ?? "Retry request is invalid.",
      },
      { status: 400 },
    );
  }

  const access = await requireWorkspaceAccessById(parsedBody.data.workspaceId);

  if (!access.ok) {
    return NextResponse.json(
      {
        error: access.error,
      },
      { status: access.status },
    );
  }

  const gated = await enforceRateLimit(
    "agentRuns",
    `${access.context.workspace.id}:${access.context.user.id}`,
  );
  if (gated.response) {
    return gated.response;
  }

  try {
    const result = await retryWallieRun({
      requestedByMemberId: access.context.currentMember.id,
      runId: parsedParams.data.runId,
      supabase: access.context.supabase,
      wake: wakeWorkerAfterResponse,
      workspace: access.context.workspace,
    });
    const processScheduled = result.created && result.jobId !== null;
    const attemptCount = result.run
      ? await loadAttemptOrdinalForRun(result.run.session_id, result.run.id).catch(() => 1)
      : undefined;

    const response: AgentRunActionResponse = buildAgentRunActionResponse({
      attemptCount,
      created: result.created,
      jobId: result.jobId,
      processScheduled,
      run: result.run,
    });

    return NextResponse.json(response, {
      status: result.run ? (result.created ? 201 : 200) : 202,
    });
  } catch (error) {
    const response = buildAgentRunActionErrorResponse(error);

    return NextResponse.json(response.body, {
      status: response.status,
    });
  }
}
