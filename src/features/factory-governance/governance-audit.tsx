import Link from "next/link";
import { z } from "zod";

import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { auditDetailSchema } from "./governance-audit-detail";
import { CopyGovernanceId } from "./governance-fields";
import { grantName, principalName, repositoryName, toolName } from "./governance-names";
import type {
  GovernanceData,
  GovernanceScope,
} from "@/features/factory-governance/governance-data";
import {
  governanceSourceQuery,
  GovernanceResourceLink,
  GovernanceTime,
} from "@/features/factory-governance/governance-resource-link";
import type { FactoryAuditEvent } from "@/lib/factories/audit";
import { factoryAuditSourceSchema, type FactoryAuditSource } from "@/lib/factories/audit-contracts";
import { factoryCommandLabels } from "@/lib/factory-machine-tokens/contracts";
import { workspaceAgentDetailPath, workspaceGovernancePath } from "@/lib/routes";

const auditActions = {
  "service_principal.created": {
    label: "Service principal created",
    source: "principal",
    idKey: "id",
  },
  "execution_grant.approved": { label: "Grant approved", source: "grant", idKey: "id" },
  "execution_grant.updated": { label: "Grant updated", source: "grant", idKey: "id" },
  "execution_grant.revoked": { label: "Grant revoked", source: "grant", idKey: "id" },
  "machine_token.issued": { label: "Machine token issued", source: "grant", idKey: "grantId" },
  "machine_token.revoked": { label: "Machine token revoked", source: "grant", idKey: "grantId" },
  "oauth_client.registered": {
    label: "OAuth client registered",
    source: "grant",
    idKey: "grantId",
  },
  "oauth_client.revoked": { label: "OAuth client revoked" },
  "oauth_grant.connected": { label: "OAuth client connected", source: "grant", idKey: "grantId" },
  "oauth_grant.revoked": { label: "OAuth client disconnected", source: "grant", idKey: "grantId" },
  "credential_binding.created": {
    label: "Credential binding created",
    source: "binding",
    idKey: "bindingId",
  },
  "credential_binding.revoked": {
    label: "Credential binding revoked",
    source: "binding",
    idKey: "bindingId",
  },
  "mcp_secret_binding.created": {
    label: "MCP credential attached",
    source: "mcp-binding",
    idKey: "bindingId",
  },
  "mcp_secret_binding.revoked": {
    label: "MCP credential revoked",
    source: "mcp-binding",
    idKey: "bindingId",
  },
} as const;

const oauthRevocationReasonSchema = z.enum(["disconnected", "refresh_reuse", "client_revoked"]);
const oauthRevocationReasons = {
  disconnected: "Disconnected by a member",
  refresh_reuse: "Refresh credential reused",
  client_revoked: "Client registration revoked",
};
function historicalName(name: string | undefined, kind: string) {
  return name ? `${name} (current name)` : `Historical ${kind} unavailable`;
}

/** List rows name things plainly; the single-event view marks names as current. */
function plainName(name: string | undefined, kind: string) {
  return name ?? `Historical ${kind} unavailable`;
}

type Namer = typeof historicalName;

function auditResource(data: GovernanceData, event: FactoryAuditEvent, named: Namer) {
  const action = auditActions[event.action as keyof typeof auditActions];
  const detail = auditDetailSchema.safeParse(event.detail).data;
  const resource =
    action && "source" in action
      ? factoryAuditSourceSchema.safeParse({
          kind: action.source,
          id: detail?.[action.idKey],
        }).data
      : undefined;
  const grantId =
    detail?.executionGrantId ??
    detail?.grantId ??
    (resource?.kind === "grant" ? resource.id : undefined);
  const agentId = detail?.factoryAgentId ?? detail?.agentId;
  const grant = data.evidence.grants.find(({ id }) => id === grantId);
  const agent = data.evidence.agents.find(({ id }) => id === agentId)?.name;
  const client = data.evidence.clients.find(({ id }) => id === detail?.clientId)?.name;
  const grantLabel =
    detail?.service_principal_id && detail.github_repository_id
      ? `${named(principalName(data, detail.service_principal_id), "service principal")} · ${named(repositoryName(data, detail.github_repository_id), "repository")}`
      : grant
        ? `${grantName(data, grant)}${named === historicalName ? " (current grant)" : ""}`
        : "Historical execution grant unavailable";
  const resourceLabel =
    resource?.kind === "principal"
      ? (detail?.name ?? named(principalName(data, resource.id), "service principal"))
      : resource?.kind === "grant"
        ? grantLabel
        : resource?.kind === "binding"
          ? [named(agent, "agent"), detail?.agentProvider ?? "Credential binding"].join(" · ")
          : resource?.kind === "mcp-binding"
            ? detail?.revisionId
              ? named(toolName(data, detail.revisionId), "MCP revision")
              : "Historical MCP credential binding unavailable"
            : detail?.clientId
              ? named(client, "OAuth client")
              : "Resource unavailable";
  return { agent, agentId, detail, grantId, grantLabel, resource, resourceLabel };
}

function AuditEventRow({
  data,
  event,
  scope,
}: {
  data: GovernanceData;
  event: FactoryAuditEvent;
  scope: GovernanceScope;
}) {
  const { detail, resourceLabel } = auditResource(data, event, plainName);
  const actor = event.actor_member_id
    ? (data.memberOptions.find(({ id }) => id === event.actor_member_id)?.label ??
      "Workspace member unavailable")
    : "Actor unavailable";
  const version = detail?.grantVersion ?? detail?.version;
  const facts = [
    resourceLabel,
    version ? `v${version}` : null,
    detail?.revocation_reason ?? null,
  ].filter(Boolean);
  return (
    <li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3 sm:px-5">
      <p className="min-w-0 flex-1 basis-[16rem] text-sm">
        <Link
          className="font-semibold text-foreground wrap-anywhere hover:text-accent"
          href={workspaceGovernancePath(scope.workspaceSlug, {
            factory: scope.factory.id,
            event: event.id,
          })}
        >
          {governanceAuditEventLabel(event.action)}
        </Link>{" "}
        <span className="text-muted [overflow-wrap:anywhere]">· {facts.join(" · ")}</span>
      </p>
      <p className="type-secondary shrink-0 text-muted">
        {actor} · <GovernanceTime value={event.created_at} />
      </p>
    </li>
  );
}

export function governanceAuditEventLabel(action: string) {
  return auditActions[action as keyof typeof auditActions]?.label ?? "Access change";
}

function AuditEventCard({
  data,
  event,
  focused,
  scope,
  titleUsesEvent,
}: {
  data: GovernanceData;
  event: FactoryAuditEvent;
  focused: boolean;
  scope: GovernanceScope;
  titleUsesEvent: boolean;
}) {
  const { factory, workspaceSlug } = scope;
  const { agent, agentId, detail, grantId, grantLabel, resource, resourceLabel } = auditResource(
    data,
    event,
    historicalName,
  );
  const actor = data.memberOptions.find(({ id }) => id === event.actor_member_id);
  const label = governanceAuditEventLabel(event.action);
  const linkProps = {
    archived: factory.status === "archived",
    factoryId: factory.id,
    workspaceSlug,
  };
  const principalId = detail?.service_principal_id ?? detail?.servicePrincipalId;
  const scopes = detail?.command_scopes ?? detail?.scopes;
  const policy = data.evidence.policies.find(
    ({ id }) => id === detail?.execution_policy_revision_id,
  );
  const oauthRevocationReason = oauthRevocationReasonSchema.safeParse(detail?.reason).data;

  return (
    <article className="min-w-0 space-y-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-foreground">
          {focused ? (
            titleUsesEvent ? (
              "Recorded event"
            ) : (
              label
            )
          ) : (
            <GovernanceResourceLink
              {...linkProps}
              source={{ kind: "event", id: event.id }}
              variant="title"
            >
              {label}
            </GovernanceResourceLink>
          )}
        </h3>
        <span className="type-label text-muted">
          <GovernanceTime value={event.created_at} />
        </span>
      </div>
      <MetadataList>
        <MetadataItem
          label="Source factory"
          value={
            linkProps.archived ? (
              factory.name
            ) : (
              <Link
                className="font-medium underline underline-offset-4"
                href={workspaceGovernancePath(workspaceSlug, { factory: event.factory_id })}
              >
                {factory.name}
              </Link>
            )
          }
        />
        <MetadataItem
          label="Actor"
          value={
            event.actor_member_id ? (
              <GovernanceResourceLink
                {...linkProps}
                source={{ kind: "actor", id: event.actor_member_id }}
              >
                {actor ? `${actor.label} (current name)` : "Workspace member unavailable"}
              </GovernanceResourceLink>
            ) : (
              "Unavailable"
            )
          }
        />
        <MetadataItem
          label="Resource"
          value={
            resource && resource.kind !== "event" && resource.kind !== "actor" ? (
              <GovernanceResourceLink {...linkProps} source={resource}>
                {resourceLabel}
              </GovernanceResourceLink>
            ) : (
              resourceLabel
            )
          }
        />
        {detail?.grantVersion && (
          <MetadataItem label="Recorded grant version" value={detail.grantVersion} />
        )}
        {detail?.version && <MetadataItem label="Recorded version" value={detail.version} />}
        {oauthRevocationReason && (
          <MetadataItem label="Reason" value={oauthRevocationReasons[oauthRevocationReason]} />
        )}
        {detail?.revocation_reason && (
          <MetadataItem
            label="Revocation reason"
            value={<span className="[overflow-wrap:anywhere]">{detail.revocation_reason}</span>}
          />
        )}
        {focused && (
          <>
            {scopes && (
              <MetadataItem
                label="Recorded command scopes"
                value={scopes.map((scope) => factoryCommandLabels[scope]).join(", ") || "None"}
              />
            )}
            {detail?.id &&
              (event.action === "machine_token.issued" ||
                event.action === "machine_token.revoked") && (
                <MetadataItem
                  label="Token ID"
                  value={<CopyGovernanceId label="Token ID" value={detail.id} />}
                />
              )}
            {principalId && (
              <MetadataItem
                label="Service principal"
                value={
                  <GovernanceResourceLink
                    {...linkProps}
                    source={{ kind: "principal", id: principalId }}
                  >
                    {historicalName(principalName(data, principalId), "service principal")}
                  </GovernanceResourceLink>
                }
              />
            )}
            {grantId && (
              <MetadataItem
                label="Execution grant"
                value={
                  <GovernanceResourceLink {...linkProps} source={{ kind: "grant", id: grantId }}>
                    {grantLabel}
                  </GovernanceResourceLink>
                }
              />
            )}
            {agentId && (
              <MetadataItem
                label="Agent"
                value={
                  <Link
                    className="font-medium underline underline-offset-4"
                    href={workspaceAgentDetailPath(workspaceSlug, agentId, { factory: factory.id })}
                  >
                    {historicalName(agent, "agent")}
                  </Link>
                }
              />
            )}
            {detail?.revisionId && (
              <MetadataItem
                label="Recorded tool revision"
                value={historicalName(toolName(data, detail.revisionId), "tool revision")}
              />
            )}
            {detail?.budget_payer_member_id && (
              <MetadataItem
                label="Recorded budget payer"
                value={
                  <GovernanceResourceLink
                    {...linkProps}
                    source={{ kind: "actor", id: detail.budget_payer_member_id }}
                  >
                    {historicalName(
                      data.memberOptions.find(({ id }) => id === detail.budget_payer_member_id)
                        ?.label,
                      "budget payer",
                    )}
                  </GovernanceResourceLink>
                }
              />
            )}
            {detail?.github_repository_id && (
              <MetadataItem
                label="Recorded writable repository"
                value={historicalName(
                  repositoryName(data, detail.github_repository_id),
                  "repository",
                )}
              />
            )}
            {detail?.read_context_repository_ids?.length ? (
              <MetadataItem
                label="Recorded read-only repositories"
                value={detail.read_context_repository_ids
                  .map((id) => historicalName(repositoryName(data, id), "repository"))
                  .join(", ")}
              />
            ) : null}
            {detail?.tool_ids?.length ? (
              <MetadataItem
                label="Recorded tool operations"
                value={detail.tool_ids
                  .map((id) => historicalName(toolName(data, id), "tool operation"))
                  .join(", ")}
              />
            ) : null}
            {detail?.execution_policy_revision_id && (
              <MetadataItem
                label="Recorded policy revision"
                value={
                  policy ? `Revision ${policy.revision}` : "Historical policy revision unavailable"
                }
              />
            )}
            {detail?.expires_at && (
              <MetadataItem
                label="Recorded expiry"
                value={<GovernanceTime value={detail.expires_at} />}
              />
            )}
          </>
        )}
      </MetadataList>
    </article>
  );
}

export function GovernanceAudit({
  cursor,
  data,
  scope,
  source,
  titleUsesEvent = false,
}: {
  cursor?: string;
  data: GovernanceData;
  scope: GovernanceScope;
  source?: FactoryAuditSource;
  titleUsesEvent?: boolean;
}) {
  const { events, nextCursor } = data.audit;
  const focused = source?.kind === "event";
  const query = { factory: scope.factory.id, ...governanceSourceQuery(source) };
  const empty = focused
    ? "This audit event is unavailable."
    : cursor
      ? "No older audit events."
      : source
        ? "No audit events for this selection."
        : "No access changes recorded yet.";
  return (
    <ContentSection
      className="scroll-mt-24"
      description={
        focused
          ? undefined
          : source
            ? "Changes recorded for this record."
            : "Every change to principals, grants, tokens, credentials and app connections in this factory."
      }
      headingId="governance-audit-heading"
      id="governance-audit"
      title={focused ? "Audit event" : "Access audit"}
    >
      {events.length > 0 ? (
        <ul
          aria-label={focused ? "Selected audit event" : "Audit events"}
          className="ui-sheet divide-y divide-border"
        >
          {events.map((event) =>
            focused ? (
              <li key={event.id}>
                <AuditEventCard
                  data={data}
                  event={event}
                  focused
                  scope={scope}
                  titleUsesEvent={titleUsesEvent}
                />
              </li>
            ) : (
              <AuditEventRow data={data} event={event} key={event.id} scope={scope} />
            ),
          )}
        </ul>
      ) : (
        <EmptyState
          density="compact"
          description={
            focused
              ? "The referenced event may have been removed or is outside this selection."
              : "Access changes show up here with who made them and when."
          }
          illustration={focused ? "shield-idle" : cursor ? "page-end" : "shield-idle"}
          title={empty}
        />
      )}
      {cursor || nextCursor ? (
        <div className="flex flex-wrap gap-2">
          {cursor && (
            <ButtonLink
              className="ui-button"
              href={`${workspaceGovernancePath(scope.workspaceSlug, query)}#governance-audit`}
            >
              Latest audit events
            </ButtonLink>
          )}
          {nextCursor && (
            <ButtonLink
              className="ui-button"
              href={`${workspaceGovernancePath(scope.workspaceSlug, { ...query, beforeAudit: nextCursor })}#governance-audit`}
            >
              Older audit events
            </ButtonLink>
          )}
        </div>
      ) : null}
    </ContentSection>
  );
}
