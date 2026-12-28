import { createWorkflowAuthoring } from "@/lib/factory-workflows/authoring";
import { createWorkflowAuthoringSchema } from "@/lib/factory-workflows/authoring-contracts";
import {
  readWorkflowAuthoringCommand,
  workflowAuthoringError,
  workflowAuthoringResponse,
} from "@/lib/factory-workflows/authoring-http";
import { resolveFactoryRouteContext } from "@/lib/factories/route-context";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Context = { params: Promise<{ workspaceId: string; factoryId: string }> };
export async function POST(request: Request, { params }: Context) {
  try {
    const context = await resolveFactoryRouteContext(params);
    if (!context.ok) return context.response;
    const command = createWorkflowAuthoringSchema.safeParse(
      await readWorkflowAuthoringCommand(request),
    );
    if (!command.success) {
      return workflowAuthoringResponse(
        {
          error: command.error.issues.some(({ path }) => path[0] === "displayName")
            ? "Enter a workflow name between 1 and 120 characters."
            : "The workflow request could not be created. Refresh the page and try again.",
        },
        400,
      );
    }
    const workflow = await createWorkflowAuthoring(
      createSupabaseAdminClient(),
      {
        workspaceId: context.workspaceId,
        factoryId: context.factoryId,
        actorUserId: context.access.user.id,
        workflowId: command.data.workflowId,
      },
      command.data.displayName,
      command.data.template,
    );
    return workflowAuthoringResponse({ workflow }, 201);
  } catch (error) {
    return workflowAuthoringError(error);
  }
}
