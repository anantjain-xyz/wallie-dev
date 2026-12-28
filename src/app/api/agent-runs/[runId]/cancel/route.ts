import { NextResponse } from "next/server";

import type { AgentRunCancelResponse } from "@/features/wallie/contracts";
import { loadAttemptOrdinalForRun } from "@/features/wallie/server";
import { logServerFailure } from "@/lib/http/server-failure";
import { buildAgentRunActionErrorResponse, buildAgentRunCancelResponse } from "@/lib/wallie/http";
import { cancelWallieRun } from "@/lib/wallie/service";

import { type AgentRunActionContext, resolveAgentRunAction } from "../action-request";

export async function POST(request: Request, { params }: AgentRunActionContext) {
  const action = await resolveAgentRunAction(request, params, "Cancel request is invalid.");
  if (!action.ok) return action.response;
  const { access, runId } = action;

  try {
    const result = await cancelWallieRun({
      runId,
      supabase: access.supabase,
      workspace: access.workspace,
    });

    const attemptCount = await loadAttemptOrdinalForRun(result.run.session_id, result.run.id).catch(
      (error: unknown) => {
        logServerFailure("run-cancel attempt lookup", error);
        return 1;
      },
    );

    const response: AgentRunCancelResponse = buildAgentRunCancelResponse({
      attemptCount,
      canceled: result.canceled,
      run: result.run,
    });

    return NextResponse.json(response, { status: 200 });
  } catch (error) {
    const response = buildAgentRunActionErrorResponse(error);

    return NextResponse.json(response.body, {
      status: response.status,
    });
  }
}
