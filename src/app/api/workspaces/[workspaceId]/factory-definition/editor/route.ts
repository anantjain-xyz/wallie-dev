import { z } from "zod";

import {
  loadFactoryEditorDocument,
  loadFactoryEditorSnapshot,
  previewFactoryEditorDefinition,
} from "@/lib/factory-definitions/editor";
import { factoryEditorPreviewRequestSchema } from "@/lib/factory-definitions/editor-contracts";
import {
  factoryDefinitionRouteParamsSchema,
  type FactoryDefinitionRouteContext,
} from "@/lib/factory-definitions/route-params";
import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/serialization";
import type { FactoryDefinitionTarget } from "@/lib/factory-definitions/storage";
import { privateError, privateJson } from "@/lib/http/private-json";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

const querySchema = z
  .object({
    revisionId: z.string().uuid().toLowerCase().optional(),
    draftId: z.string().uuid().optional(),
    activationNumber: z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(z.number().int().safe().positive())
      .optional(),
    includeActivationEvidence: z.literal("true").optional(),
  })
  .strict()
  .refine(({ revisionId, draftId, activationNumber, includeActivationEvidence }) =>
    includeActivationEvidence
      ? Boolean(revisionId && activationNumber && !draftId)
      : draftId
        ? !revisionId && !activationNumber
        : !activationNumber || Boolean(revisionId),
  );

export async function GET(request: Request, { params }: FactoryDefinitionRouteContext) {
  const workspace = factoryDefinitionRouteParamsSchema.safeParse(await params);
  const query = new URL(request.url).searchParams;
  const selection = querySchema.safeParse(Object.fromEntries(query));
  if (!workspace.success || !selection.success || query.size !== new Set(query.keys()).size) {
    return privateError("Invalid factory definition editor request.", 400);
  }

  try {
    const access = await requireWorkspaceAccessById(workspace.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return privateError(access.error, access.status);
    const { workspace: authorized, supabase } = access.context;
    const { draftId, revisionId, activationNumber, includeActivationEvidence } = selection.data;
    const target: FactoryDefinitionTarget | null = draftId
      ? { kind: "draft", id: draftId }
      : revisionId
        ? { kind: "revision", id: revisionId }
        : null;
    if (target) {
      const document = await loadFactoryEditorDocument(
        supabase,
        authorized.id,
        target,
        workspace.data.factoryId,
        activationNumber,
        includeActivationEvidence === "true",
      );
      return document
        ? privateJson({ document })
        : privateError("Factory definition record not found.", 404);
    }

    const snapshot = await loadFactoryEditorSnapshot(
      supabase,
      authorized.id,
      workspace.data.factoryId,
    );
    return snapshot
      ? privateJson({ snapshot })
      : privateError(
          workspace.data.factoryId ? "Selected factory unavailable." : "Default factory not found.",
          404,
        );
  } catch {
    return privateError("Could not load the factory definition editor.", 500);
  }
}

export async function POST(request: Request, { params }: FactoryDefinitionRouteContext) {
  const workspace = factoryDefinitionRouteParamsSchema.safeParse(await params);
  if (!workspace.success) return privateError("Invalid workspace id.", 400);

  try {
    const access = await requireWorkspaceAccessById(workspace.data.workspaceId, {
      requireManager: true,
    });
    if (!access.ok) return privateError(access.error, access.status);

    const body = parseFactoryDefinitionJson(await request.text().catch(() => ""));
    if (!body.ok) return privateError(body.message, 400);
    const command = factoryEditorPreviewRequestSchema.safeParse(body.value);
    if (!command.success) {
      return privateError("Invalid factory definition preview request.", 400);
    }
    const { workspace: authorized, supabase } = access.context;
    const result = await previewFactoryEditorDefinition(
      supabase,
      authorized.id,
      command.data,
      workspace.data.factoryId,
    );
    return result.ok
      ? privateJson({ content: result.content })
      : privateJson({ error: result.error, diagnostics: result.diagnostics }, result.status);
  } catch {
    return privateError("Could not preview the factory definition.", 500);
  }
}
