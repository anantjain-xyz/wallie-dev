import { NextResponse } from "next/server";

import type { AgentRunActionResponse } from "@/features/wallie/contracts";
import { loadAttemptOrdinalForRun } from "@/features/wallie/server";
import { buildAgentRunActionErrorResponse, buildAgentRunActionResponse } from "@/lib/wallie/http";
import { retryWallieRun } from "@/lib/wallie/service";
import { wakeWorkerAfterResponse } from "@/lib/worker/wake-after-response";

import { type AgentRunActionContext, resolveAgentRunAction } from "../action-request";

export async function POST(request: Request, { params }: AgentRunActionContext) {
  const action = await resolveAgentRunAction(request, params, "Retry request is invalid.");
  if (!action.ok) return action.response;
  const { access, runId } = action;

  try {
    const result = await retryWallieRun({
      requestedByMemberId: access.currentMember.id,
      runId,
      supabase: access.supabase,
      wake: wakeWorkerAfterResponse,
      workspace: access.workspace,
    });
    const attemptCount = result.run
      ? await loadAttemptOrdinalForRun(result.run.session_id, result.run.id).catch(() => 1)
      : undefined;

    const response: AgentRunActionResponse = buildAgentRunActionResponse({
      attemptCount,
      created: result.created,
      jobId: result.jobId,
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
