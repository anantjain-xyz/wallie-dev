import {
  cancelFactoryDefinitionSmokeTest,
  readFactoryDefinitionSmokeTest,
} from "@/lib/factory-definitions/candidate-smoke";
import {
  candidateSmokeCancelQuerySchema,
  candidateSmokeHistoryQuerySchema,
  candidateSmokeIdSchema,
} from "@/lib/factory-definitions/candidate-smoke-contracts";
import { privateError, privateJson } from "@/lib/http/private-json";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  factoryDefinitionRouteParamsSchema,
  type FactoryDefinitionRouteContext,
} from "@/lib/factory-definitions/route-params";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

type FactoryCandidateRouteContext = {
  params: Promise<Awaited<FactoryDefinitionRouteContext["params"]> & { testId: string }>;
};

export async function GET(request: Request, { params }: FactoryCandidateRouteContext) {
  const routeParams = await params;
  const workspace = factoryDefinitionRouteParamsSchema.safeParse(routeParams);
  const testId = candidateSmokeIdSchema.safeParse(routeParams.testId);
  const search = new URL(request.url).searchParams;
  const query = candidateSmokeHistoryQuerySchema.safeParse(Object.fromEntries(search));
  if (!workspace.success || !testId.success || !query.success || search.size !== 3) {
    return privateError("Specify an exact candidate and smoke test ID.", 400);
  }

  try {
    const access = await requireWorkspaceAccessById(workspace.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return privateError(access.error, access.status);

    const result = await readFactoryDefinitionSmokeTest({
      client: access.context.supabase,
      workspaceId: access.context.workspace.id,
      ...(workspace.data.factoryId ? { factoryId: workspace.data.factoryId } : {}),
      testId: testId.data,
      ...query.data,
    });
    return result.ok
      ? privateJson({ test: result.test })
      : privateError(result.error, result.status);
  } catch {
    return privateError("Could not load the candidate smoke test.", 500);
  }
}

export async function DELETE(request: Request, { params }: FactoryCandidateRouteContext) {
  const routeParams = await params;
  const workspace = factoryDefinitionRouteParamsSchema.safeParse(routeParams);
  const testId = candidateSmokeIdSchema.safeParse(routeParams.testId);
  const search = new URL(request.url).searchParams;
  const query = candidateSmokeCancelQuerySchema.safeParse(Object.fromEntries(search));
  if (!workspace.success || !testId.success || !query.success || search.size !== 1) {
    return privateError(
      "Specify a workspace, candidate smoke test ID, and definition digest.",
      400,
    );
  }

  try {
    const access = await requireWorkspaceAccessById(workspace.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return privateError(access.error, access.status);

    const result = await cancelFactoryDefinitionSmokeTest({
      admin: createSupabaseAdminClient(),
      workspaceId: access.context.workspace.id,
      ...(workspace.data.factoryId ? { factoryId: workspace.data.factoryId } : {}),
      actorUserId: access.context.user.id,
      testId: testId.data,
      digest: query.data.digest,
    });
    return result.ok
      ? privateJson({ test: result.test })
      : privateError(result.error, result.status);
  } catch {
    return privateError("Could not cancel the candidate smoke test.", 500);
  }
}
