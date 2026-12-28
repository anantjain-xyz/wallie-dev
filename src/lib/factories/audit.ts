import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  factoryAuditCursorTokenSchema,
  factoryAuditEventIdSchema,
  factoryAuditFacetSchema,
  factoryAuditSourceSchema,
  type FactoryAuditSource,
} from "@/lib/factories/audit-contracts";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { readPages } from "@/lib/supabase/read-pages";

export type { FactoryAuditSource } from "@/lib/factories/audit-contracts";

type AuditFacet = z.infer<typeof factoryAuditFacetSchema>;
type AuditPageQuery = {
  limit?: number;
  cursor?: string;
  facet?: AuditFacet;
  source?: FactoryAuditSource;
};

export type FactoryAuditEvent = Pick<
  Tables<"factory_audit_events">,
  "action" | "actor_member_id" | "created_at" | "detail" | "factory_id" | "subject_member_id"
> & { id: string };

const executionGrantActions = [
  "execution_grant.approved",
  "execution_grant.updated",
  "execution_grant.revoked",
];
const grantBoundActions = [
  "machine_token.issued",
  "machine_token.revoked",
  "oauth_client.registered",
  "oauth_grant.connected",
  "oauth_grant.revoked",
];
const resourceFilters = {
  principal: { actions: ["service_principal.created"], key: "id" },
  binding: {
    actions: ["credential_binding.created", "credential_binding.revoked"],
    key: "bindingId",
  },
  "mcp-binding": {
    actions: ["mcp_secret_binding.created", "mcp_secret_binding.revoked"],
    key: "bindingId",
  },
};
/** Every action that names its grant, by the detail key it records the grant's ID under. */
const grantFilters = [
  { actions: executionGrantActions, key: "id" },
  {
    actions: [...grantBoundActions, ...resourceFilters["mcp-binding"].actions],
    key: "grantId",
  },
  { actions: resourceFilters.binding.actions, key: "executionGrantId" },
];
const governanceActions = [
  ...Object.values(resourceFilters).flatMap(({ actions }) => actions),
  ...executionGrantActions,
  ...grantBoundActions,
  "oauth_client.revoked",
];

const auditCursorSchema = z
  .object({
    version: z.literal(1),
    workspaceId: z.string().uuid(),
    factoryId: z.string().uuid(),
    source: factoryAuditSourceSchema.nullable(),
    facet: factoryAuditFacetSchema.nullable(),
    createdAt: z.string().datetime({ offset: true }),
    id: factoryAuditEventIdSchema,
  })
  .strict();

export class FactoryAuditCursorError extends Error {
  constructor() {
    super("This audit cursor is invalid for the selected history.");
    this.name = "FactoryAuditCursorError";
  }
}

export async function readFactoryAuditPage(
  client: SupabaseClient<Database>,
  workspaceId: string,
  factoryId: string,
  query: AuditPageQuery = {},
): Promise<{ events: FactoryAuditEvent[]; nextCursor: string | null }> {
  const { limit = 50, cursor, source = null, facet = null } = query;
  const scope = { version: 1, workspaceId, factoryId, source, facet } satisfies Pick<
    z.infer<typeof auditCursorSchema>,
    "version" | "workspaceId" | "factoryId" | "source" | "facet"
  >;
  const after = cursor === undefined ? null : readAuditCursor(cursor);
  if (
    after &&
    (after.workspaceId !== scope.workspaceId ||
      after.factoryId !== scope.factoryId ||
      after.facet !== scope.facet ||
      after.source?.kind !== scope.source?.kind ||
      after.source?.id !== scope.source?.id)
  ) {
    throw new FactoryAuditCursorError();
  }
  let request = client
    .from("factory_audit_events")
    .select(
      "event_id:id::text, factory_id, action, actor_member_id, subject_member_id, detail, created_at",
    )
    .eq("workspace_id", workspaceId)
    .eq("factory_id", factoryId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (source?.kind === "event") {
    request = request.filter("id", "eq", source.id);
  } else if (source?.kind === "actor") {
    request = request.eq("actor_member_id", source.id);
  } else if (source?.kind === "grant") {
    const grantId = factoryAuditSourceSchema.parse(source).id;
    const filters = grantFilters.map(
      ({ actions, key }) => `and(action.in.(${actions.join(",")}),detail->>${key}.eq.${grantId})`,
    );
    const bindingIds = await readGrantBindingIds(client, workspaceId, factoryId, grantId);
    if (bindingIds.length > 0) {
      filters.push(
        `and(action.in.(credential_binding.revoked,mcp_secret_binding.revoked),detail->>bindingId.in.(${bindingIds.join(",")}))`,
      );
    }
    request = request.or(filters.join(","));
  } else if (source) {
    const { actions, key } = resourceFilters[source.kind];
    request = request.in("action", actions).eq(`detail->>${key}`, source.id);
  }
  if (facet && (!source || source.kind === "event" || source.kind === "actor")) {
    request = request.in("action", governanceActions);
  }

  if (after) {
    const { createdAt, id } = after;
    request = request.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`);
  }

  const { data, error } = await request;
  if (error) throw error;
  const events = data.slice(0, limit).map(({ event_id: id, ...event }) => ({ ...event, id }));
  const last = events.at(-1);
  const nextCursor =
    data.length > limit && last
      ? Buffer.from(JSON.stringify({ ...scope, createdAt: last.created_at, id: last.id })).toString(
          "base64url",
        )
      : null;
  return { events, nextCursor };
}

/**
 * Revocations recorded before they named their grant name only the binding, so find
 * the grant's. A grant can have created more bindings than fit in one filter, so
 * return only those with such a revocation.
 */
async function readGrantBindingIds(
  client: SupabaseClient<Database>,
  workspaceId: string,
  factoryId: string,
  grantId: string,
) {
  const readBindingIds = (filter: string) =>
    readPages((from, to) =>
      client
        .from("factory_audit_events")
        .select("binding_id:detail->>bindingId")
        .eq("workspace_id", workspaceId)
        .eq("factory_id", factoryId)
        .or(filter)
        .order("id")
        .range(from, to),
    );
  const [created, revoked] = await Promise.all([
    readBindingIds(
      `and(action.eq.credential_binding.created,detail->>executionGrantId.eq.${grantId}),` +
        `and(action.eq.mcp_secret_binding.created,detail->>grantId.eq.${grantId})`,
    ),
    readBindingIds(
      "and(action.eq.credential_binding.revoked,detail->>executionGrantId.is.null)," +
        "and(action.eq.mcp_secret_binding.revoked,detail->>grantId.is.null)",
    ),
  ]);
  const unnamed = new Set(revoked.map(({ binding_id }) => binding_id));
  return created.flatMap(({ binding_id }) =>
    binding_id && unnamed.has(binding_id) ? [binding_id] : [],
  );
}

function readAuditCursor(cursor: string) {
  try {
    const token = factoryAuditCursorTokenSchema.parse(cursor);
    return auditCursorSchema.parse(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
  } catch {
    throw new FactoryAuditCursorError();
  }
}
