import { NextResponse } from "next/server";
import { z } from "zod";

import {
  loadWorkspaceOnboardingData,
  updateWorkspaceOnboardingData,
} from "@/features/onboarding/data";
import {
  type WorkspaceOnboardingMutationErrorResponse,
  workspaceOnboardingMutationRequestSchema,
} from "@/lib/onboarding/contracts";
import { workspaceIdParamsSchema } from "@/lib/workspaces";

type RouteContext = {
  params: Promise<{ workspaceId: string }>;
};

function mutationErrorResponse(error: string, status: number) {
  return NextResponse.json(
    { error, kind: "onboarding-mutation-error" } satisfies WorkspaceOnboardingMutationErrorResponse,
    { status },
  );
}

export async function GET(_request: Request, context: RouteContext) {
  const parsedParams = workspaceIdParamsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: parsedParams.error.issues[0]?.message ?? "Invalid workspace id." },
      { status: 400 },
    );
  }

  const result = await loadWorkspaceOnboardingData(parsedParams.data.workspaceId);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result.data);
}

export async function PATCH(request: Request, context: RouteContext) {
  const parsedParams = workspaceIdParamsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return mutationErrorResponse(
      parsedParams.error.issues[0]?.message ?? "Invalid workspace id.",
      400,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return mutationErrorResponse("Invalid JSON body.", 400);
  }

  const parsed = workspaceOnboardingMutationRequestSchema.safeParse(body);
  if (!parsed.success) {
    return mutationErrorResponse(
      parsed.error.issues[0]?.message ?? "Invalid onboarding payload.",
      400,
    );
  }

  try {
    const result = await updateWorkspaceOnboardingData(parsedParams.data.workspaceId, parsed.data);

    if (!result.ok) {
      if ("conflict" in result) {
        return NextResponse.json(result.conflict, { status: 409 });
      }
      return mutationErrorResponse(result.error, result.status);
    }

    return NextResponse.json(result.data);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return mutationErrorResponse(error.issues[0]?.message ?? "Invalid onboarding state.", 500);
    }

    throw error;
  }
}
