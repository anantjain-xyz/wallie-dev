import {
  factoryDefinitionRouteParamsSchema,
  type FactoryDefinitionRouteContext,
} from "@/lib/factory-definitions/route-params";
import { loadNamedFactoryReferences } from "@/lib/factory-definitions/named-reference-catalog";
import {
  namedReferencesRequestSchema,
  namedReferencesResponseSchema,
} from "@/lib/factory-definitions/named-reference-contracts";
import { selectFactory } from "@/lib/factory-definitions/storage";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { privateError, privateJson } from "@/lib/http/private-json";
import { requireWorkspaceAccessById } from "@/lib/workspaces/access";

export async function POST(request: Request, { params }: FactoryDefinitionRouteContext) {
  const parsed = factoryDefinitionRouteParamsSchema.safeParse(await params);
  if (!parsed.success || !parsed.data.factoryId) return privateError("Invalid factory.", 400);
  const { workspaceId, factoryId } = parsed.data;
  try {
    const access = await requireWorkspaceAccessById(workspaceId, { requireManager: true });
    if (!access.ok) return privateError(access.error, access.status);
    const { supabase } = access.context;
    const factory = await selectFactory(supabase, workspaceId, factoryId);
    if (factory.error) throw factory.error;
    if (!factory.data) return privateError("Factory unavailable.", 404);
    const body = await readBoundedJsonBody(request, 900_000);
    if (!body.ok)
      return privateError(
        "Invalid reference lookup.",
        body.code === "request_too_large"
          ? 413
          : body.code === "unsupported_media_type"
            ? 415
            : 400,
      );
    const query = namedReferencesRequestSchema.safeParse(body.body);
    if (!query.success) return privateError("Invalid reference lookup.", 400);
    return privateJson(
      namedReferencesResponseSchema.parse(
        await loadNamedFactoryReferences(supabase, workspaceId, factoryId, query.data),
      ),
    );
  } catch {
    return privateError("Could not load named references.", 500);
  }
}
