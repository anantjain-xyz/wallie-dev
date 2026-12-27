import { NextResponse } from "next/server";

import { completeWorkspaceOnboarding } from "@/features/onboarding/data";
import {
  type WorkspaceOnboardingMutationErrorResponse,
  workspaceOnboardingCompletionRequestSchema,
} from "@/lib/onboarding/contracts";
import { workspaceIdParamsSchema } from "@/lib/workspaces";

type RouteContext = {
  params: Promise<{ workspaceId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const parsedParams = workspaceIdParamsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return NextResponse.json(
      {
        error: parsedParams.error.issues[0]?.message ?? "Invalid workspace id.",
        kind: "onboarding-mutation-error",
      } satisfies WorkspaceOnboardingMutationErrorResponse,
      { status: 400 },
    );
  }

  const parsedBody = workspaceOnboardingCompletionRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsedBody.success) {
    return NextResponse.json(
      {
        error: parsedBody.error.issues[0]?.message ?? "Invalid onboarding completion payload.",
        kind: "onboarding-mutation-error",
      } satisfies WorkspaceOnboardingMutationErrorResponse,
      { status: 400 },
    );
  }

  const result = await completeWorkspaceOnboarding(
    parsedParams.data.workspaceId,
    parsedBody.data.expectedUpdatedAt,
  );

  if (!result.ok) {
    if (result.conflict) {
      return NextResponse.json(result.conflict, { status: 409 });
    }
    return NextResponse.json(
      {
        blockers: result.blockers ?? [],
        error: result.error,
        kind: "onboarding-mutation-error",
      },
      { status: result.status },
    );
  }

  return NextResponse.json(result.data);
}
