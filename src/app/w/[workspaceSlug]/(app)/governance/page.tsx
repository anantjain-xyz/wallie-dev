import type { ReactNode } from "react";
import Link from "next/link";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { BackLink } from "@/components/ui/back-link";
import {
  MetadataItem,
  MetadataList,
  PageContainer,
  PageHeader,
  PageSection,
} from "@/components/ui/page-shell";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  ApproveGrant,
  CreateServicePrincipal,
} from "@/features/factory-governance/governance-actions";
import { GrantMachineTokens } from "@/features/factory-governance/governance-machine-tokens";
import { GovernanceEventSubscriptions } from "@/features/factory-governance/governance-event-subscriptions";
import {
  GovernanceAudit,
  governanceAuditEventLabel,
} from "@/features/factory-governance/governance-audit";
import {
  loadGovernance,
  loadGovernanceScope,
  type GovernanceData,
  type GovernanceScope,
} from "@/features/factory-governance/governance-data";
import {
  GovernanceResourcePages,
  governanceSourceQuery,
} from "@/features/factory-governance/governance-resource-link";
import {
  CredentialCard,
  GrantCard,
  PrincipalCard,
} from "@/features/factory-governance/governance-resources";
import { principalName } from "@/features/factory-governance/governance-names";
import { CopyGovernanceId } from "@/features/factory-governance/governance-fields";
import { loadGovernanceSubscriptions } from "@/features/factory-governance/governance-subscriptions-data";
import { FactoryAuditCursorError } from "@/lib/factories/audit";
import {
  factoryAuditCursorTokenSchema,
  factoryAuditSourceSchema,
  type FactoryAuditSource,
} from "@/lib/factories/audit-contracts";
import { workspaceGovernancePath, workspaceSettingsPath } from "@/lib/routes";

const sourceKinds = {
  actor: "actor",
  binding: "binding",
  event: "event",
  grant: "grant",
  mcpBinding: "mcp-binding",
  principal: "principal",
} satisfies Record<string, FactoryAuditSource["kind"]>;

const filters = z.object({
  afterBinding: z.string().uuid().optional(),
  afterGrant: z.string().uuid().optional(),
  afterPrincipal: z.string().uuid().optional(),
  afterToken: z.string().uuid().optional(),
  beforeAudit: factoryAuditCursorTokenSchema.optional(),
  afterOAuthClient: z.string().uuid().optional(),
  afterOAuthGrant: z.string().uuid().optional(),
});

type Filters = z.output<typeof filters>;
type Query = Partial<
  Record<keyof typeof sourceKinds | keyof Filters | "factory", string | string[]>
>;

const GOVERNANCE_FACTORY_RESET_PARAMS = [
  "principal",
  "grant",
  "binding",
  "mcpBinding",
  "event",
  "actor",
  "afterGrant",
  "afterPrincipal",
  "afterBinding",
  "afterToken",
  "beforeAudit",
  "afterOAuthClient",
  "afterOAuthGrant",
] as const;

function Unavailable({
  actions,
  href,
  linkLabel = "Back to access",
  text,
}: {
  actions?: ReactNode;
  href: string;
  linkLabel?: string;
  text: string;
}) {
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader actions={actions} actionsRightOnDesktop title="Access" />
      <div className="ui-sheet space-y-3 p-4 sm:p-5">
        <p className="type-secondary text-muted">{text}</p>
        <BackLink className="ui-button" href={href}>
          {linkLabel}
        </BackLink>
      </div>
    </PageContainer>
  );
}

function GrantApproval({ children, open }: { children: ReactNode; open?: boolean }) {
  return (
    <details className="mt-4" open={open || undefined}>
      <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2.5 focus-visible:outline-2 focus-visible:outline-accent">
        Approve an execution grant
      </summary>
      <div className="mt-2 scroll-mt-24" id="approve-grant" tabIndex={-1}>
        {children}
      </div>
    </details>
  );
}

function GovernanceResources({
  data,
  filters: query,
  scope,
  source,
  subscriptions,
}: {
  data: GovernanceData;
  filters: Filters;
  scope: GovernanceScope;
  source?: FactoryAuditSource;
  subscriptions: Awaited<ReturnType<typeof loadGovernanceSubscriptions>> | null;
}) {
  const { factory, workspaceSlug } = scope;
  const { bindings, canApprove, grantList, memberOptions, nextBinding, principalList } = data;
  const actionScope = { factoryId: factory.id, workspaceId: scope.workspaceId, workspaceSlug };
  const selectedBinding = bindings.find(({ id }) => id === data.selectedBindingId);
  const selectedActor =
    source?.kind === "actor" ? memberOptions.find(({ id }) => id === source.id) : null;
  const eventDependenciesUnavailable =
    !subscriptions ||
    subscriptions.subscriptions.some(
      ({ authorized, status, grantId, grantVersion }) =>
        authorized && status !== "revoked" && (!grantId || grantVersion === undefined),
    );
  const grantDependencies = (grant: NonNullable<typeof grantList.selected>) =>
    subscriptions?.subscriptions
      .filter(
        (subscription) =>
          subscription.authorized &&
          subscription.status !== "revoked" &&
          subscription.grantId === grant.id &&
          subscription.grantVersion === grant.version,
      )
      .map(({ name }) => `Event subscription: ${name}`);
  const filterHref = (key: "afterBinding" | "afterGrant" | "afterPrincipal", value?: string) =>
    workspaceGovernancePath(workspaceSlug, { factory: factory.id, ...query, [key]: value });
  const approve = (
    <ApproveGrant
      key={principalList.selected?.id ?? factory.id}
      isOperator={scope.isOperator}
      members={memberOptions
        .filter(({ active }) => active)
        .map(({ id, choiceLabel }) => ({ id, label: choiceLabel }))}
      policies={data.policyOptions}
      principals={data.principalOptions}
      repositories={data.repositoryOptions}
      scope={actionScope}
      selectedPrincipal={principalList.selected?.id}
      tools={data.toolOptions}
    />
  );

  if (source) {
    switch (source.kind) {
      case "principal":
        return (
          <>
            <PageSection title="Service principal">
              {principalList.selected ? (
                <div className="ui-sheet">
                  <PrincipalCard
                    data={data}
                    focused
                    principal={principalList.selected}
                    scope={scope}
                  />
                </div>
              ) : (
                <p className="type-secondary text-muted">This service principal is unavailable.</p>
              )}
            </PageSection>
            {principalList.selected && canApprove && <GrantApproval>{approve}</GrantApproval>}
          </>
        );
      case "grant":
        return (
          <>
            <PageSection title="Execution grant">
              {grantList.selected ? (
                <div className="ui-sheet">
                  <GrantCard
                    data={data}
                    eventDependencies={grantDependencies(grantList.selected)}
                    eventDependenciesUnavailable={eventDependenciesUnavailable}
                    focused
                    grant={grantList.selected}
                    scope={scope}
                  />
                </div>
              ) : (
                <p className="type-secondary text-muted">This execution grant is unavailable.</p>
              )}
            </PageSection>
            {grantList.selected && (
              <PageSection
                anchorId="machine-tokens"
                className="scroll-mt-24"
                title="Machine tokens"
              >
                <GrantMachineTokens
                  key={`${source.id}:${grantList.selected.version}:${query.afterToken ?? ""}`}
                  asOf={data.asOf}
                  factoryActive={canApprove}
                  paged={Boolean(query.afterToken)}
                  factoryId={factory.id}
                  grant={{
                    id: grantList.selected.id,
                    version: grantList.selected.version,
                    command_scopes: grantList.selected.command_scopes,
                    expires_at: grantList.selected.expires_at,
                    revoked_at: grantList.selected.revoked_at,
                  }}
                  tokens={data.tokenList.entries}
                  workspaceId={scope.workspaceId}
                />
                <GovernanceResourcePages
                  href={`${workspaceGovernancePath(workspaceSlug, {
                    factory: factory.id,
                    grant: source.id,
                  })}#machine-tokens`}
                  next={
                    data.tokenList.next &&
                    `${workspaceGovernancePath(workspaceSlug, {
                      factory: factory.id,
                      grant: source.id,
                      afterToken: data.tokenList.next,
                    })}#machine-tokens`
                  }
                  previous={Boolean(query.afterToken)}
                />
              </PageSection>
            )}
          </>
        );
      case "binding":
        return (
          <PageSection
            anchorId="credential-ownership"
            className="scroll-mt-24"
            title="Service credential bindings"
          >
            {selectedBinding ? (
              <div className="ui-sheet">
                <CredentialCard credential={selectedBinding} data={data} focused scope={scope} />
              </div>
            ) : (
              <p className="type-secondary text-muted">This credential binding is unavailable.</p>
            )}
          </PageSection>
        );
      case "actor":
        return (
          <PageSection title="Actor details">
            <div className="ui-sheet p-4 sm:p-5">
              <MetadataList>
                <MetadataItem
                  label="Workspace member"
                  value={selectedActor?.label ?? "Workspace member unavailable"}
                />
                <MetadataItem
                  label="Member ID"
                  monospace
                  value={<CopyGovernanceId label="Member ID" value={source.id} />}
                />
              </MetadataList>
            </div>
          </PageSection>
        );
      case "mcp-binding": {
        const binding = data.evidence.mcpBindings.find(({ id }) => id === source.id);
        const revision = data.evidence.toolRevisions.find(
          ({ id }) => id === binding?.tool_revision_id,
        );
        const agent = data.evidence.agents.find(({ id }) => id === binding?.factory_agent_id);
        return (
          <PageSection title="MCP credential binding">
            <div className="ui-sheet p-4 sm:p-5">
              {binding || data.audit.events.length || query.beforeAudit ? (
                <MetadataList>
                  <MetadataItem
                    label="Agent"
                    value={agent?.name ?? "Historical agent unavailable"}
                  />
                  <MetadataItem
                    label="MCP server revision"
                    value={
                      revision
                        ? `${revision.factory_mcp_servers.name} · v${revision.revision_number}`
                        : "Historical tool revision unavailable"
                    }
                  />
                  {revision && (
                    <MetadataItem
                      label="Operations in this revision"
                      value={revision.operation_names.join(", ") || "None"}
                    />
                  )}
                  <MetadataItem
                    label="Binding ID"
                    monospace
                    value={<CopyGovernanceId label="Binding ID" value={source.id} />}
                  />
                </MetadataList>
              ) : (
                <p className="type-secondary text-muted">
                  This MCP credential binding is unavailable.
                </p>
              )}
            </div>
          </PageSection>
        );
      }
      case "event":
        return null;
    }
  }

  const newPrincipal = canApprove ? (
    <CreateServicePrincipal factoryName={factory.name} key={factory.id} scope={actionScope} />
  ) : null;
  return (
    <>
      <PageSection anchorId="execution-grants" className="scroll-mt-24" title="Execution grants">
        {grantList.entries.length ? (
          <div className="ui-sheet divide-y divide-border">
            {grantList.entries.map((grant) => (
              <GrantCard data={data} grant={grant} key={grant.id} scope={scope} />
            ))}
          </div>
        ) : (
          <p className="type-secondary text-muted">
            {query.afterGrant ? "No more execution grants." : "No execution grants yet."}
          </p>
        )}
        <GovernanceResourcePages
          href={`${filterHref("afterGrant")}#execution-grants`}
          next={grantList.next && `${filterHref("afterGrant", grantList.next)}#execution-grants`}
          previous={Boolean(query.afterGrant)}
        />
        {canApprove && (
          <GrantApproval open={!grantList.entries.length && !query.afterGrant}>
            {approve}
          </GrantApproval>
        )}
      </PageSection>
      <PageSection
        actions={principalList.entries.length ? newPrincipal : null}
        anchorId="service-principals"
        className="scroll-mt-24"
        title="Service principals"
      >
        {principalList.entries.length ? (
          <div className="ui-sheet divide-y divide-border">
            {principalList.entries.map((principal) => (
              <PrincipalCard data={data} key={principal.id} principal={principal} scope={scope} />
            ))}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="type-secondary text-muted">
              {query.afterPrincipal
                ? "No service principals on this page."
                : "No service principals yet."}
            </p>
            {!query.afterPrincipal ? newPrincipal : null}
          </div>
        )}
        <GovernanceResourcePages
          href={`${filterHref("afterPrincipal")}#service-principals`}
          next={
            principalList.next &&
            `${filterHref("afterPrincipal", principalList.next)}#service-principals`
          }
          previous={Boolean(query.afterPrincipal)}
        />
      </PageSection>
      <PageSection
        anchorId="credential-ownership"
        className="scroll-mt-24"
        title="Service credential bindings"
      >
        {bindings.length ? (
          <div className="ui-sheet divide-y divide-border">
            {bindings.map((credential) => (
              <CredentialCard
                credential={credential}
                data={data}
                key={credential.id}
                scope={scope}
              />
            ))}
          </div>
        ) : (
          <p className="type-secondary text-muted">
            {query.afterBinding
              ? "No more credential bindings."
              : "No service credentials attached yet."}
          </p>
        )}
        <GovernanceResourcePages
          href={`${filterHref("afterBinding")}#credential-ownership`}
          next={nextBinding && `${filterHref("afterBinding", nextBinding)}#credential-ownership`}
          previous={Boolean(query.afterBinding)}
        />
      </PageSection>
    </>
  );
}

async function GovernancePage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Query>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const [scope, factories] = await Promise.all([
    loadGovernanceScope(workspaceSlug, query.factory),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const managedFactories = factories.filter(({ canManage }) => canManage);
  if (!scope && managedFactories.length === 0) {
    const requested = typeof query.factory === "string" ? query.factory.toLowerCase() : null;
    const knownRoleBlock = factories.some(
      ({ id }) => query.factory === undefined || query.factory === "all" || requested === id,
    );
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <PageHeader title="Access" />
        <div className="ui-sheet space-y-3 p-4 sm:p-5">
          <h2 className="font-semibold text-foreground">
            {knownRoleBlock
              ? "Factory manager access required"
              : "No factories are available for this view"}
          </h2>
          {knownRoleBlock && (
            <p className="type-secondary text-muted">
              Ask a workspace owner, admin, or factory manager for access.
            </p>
          )}
          <Link
            className="ui-button"
            href={`${workspaceSettingsPath(workspaceSlug, { category: "personal" })}#connected-clients`}
          >
            Manage your app connections
          </Link>
        </div>
      </PageContainer>
    );
  }
  if (!scope)
    return (
      <FactoryUnavailable
        actions={
          <FactorySelector
            factories={managedFactories}
            resetParams={GOVERNANCE_FACTORY_RESET_PARAMS}
            selectedValue="unavailable"
          />
        }
        title="Access"
        workspaceSlug={workspaceSlug}
      />
    );

  const { factory } = scope;
  const factorySelector = (
    <FactorySelector
      factories={managedFactories}
      resetParams={GOVERNANCE_FACTORY_RESET_PARAMS}
      selectedValue={factory.id}
    />
  );
  const overviewHref = workspaceGovernancePath(workspaceSlug, { factory: factory.id });
  const sources = Object.entries(sourceKinds).flatMap(([key, kind]) => {
    const id = query[key as keyof typeof sourceKinds];
    return id === undefined ? [] : [{ kind, id }];
  });
  const source = factoryAuditSourceSchema.optional().safeParse(sources[0]);
  if (sources.length > 1 || !source.success) {
    return (
      <Unavailable
        actions={factorySelector}
        href={overviewHref}
        text="This access record is unavailable."
      />
    );
  }
  const parsed = filters.safeParse(query);
  const historyHref = workspaceGovernancePath(workspaceSlug, {
    factory: factory.id,
    ...governanceSourceQuery(source.data),
  });
  if (!parsed.success) {
    const badAuditCursor = parsed.error.issues.every(({ path }) => path[0] === "beforeAudit");
    return (
      <Unavailable
        actions={factorySelector}
        href={badAuditCursor ? `${historyHref}#governance-audit` : overviewHref}
        linkLabel={badAuditCursor ? "View latest audit events" : undefined}
        text={
          badAuditCursor
            ? "This audit page link is unavailable."
            : "This access page link is unavailable."
        }
      />
    );
  }

  const { beforeAudit, afterOAuthClient, afterOAuthGrant, ...pages } = parsed.data;
  let data: GovernanceData;
  let subscriptions: Awaited<ReturnType<typeof loadGovernanceSubscriptions>> | null;
  try {
    [data, subscriptions] = await Promise.all([
      loadGovernance(scope, { ...pages, auditCursor: beforeAudit, source: source.data }),
      !source.data || source.data.kind === "grant"
        ? loadGovernanceSubscriptions(scope).catch(() => null)
        : null,
    ]);
  } catch (error) {
    if (error instanceof FactoryAuditCursorError) {
      return (
        <Unavailable
          actions={factorySelector}
          href={`${historyHref}#governance-audit`}
          linkLabel="View latest audit events"
          text="This audit page link is unavailable."
        />
      );
    }
    return (
      <Unavailable
        actions={factorySelector}
        href={overviewHref}
        text="Couldn’t load access records. Reload this page to try again."
      />
    );
  }

  const oauthClientsHref = `${workspaceSettingsPath(workspaceSlug, { category: "workspace", afterOAuthClient })}#oauth-clients`;
  const oauthConnectionsHref = scope.isOperator
    ? `${workspaceSettingsPath(workspaceSlug, { category: "workspace", afterOAuthGrant })}#workspace-oauth-connections`
    : `${workspaceSettingsPath(workspaceSlug, { category: "personal", afterOAuthGrant })}#connected-clients`;

  const selectedPrincipal = data.principalList.selected;
  const selectedGrant = data.grantList.selected;
  const selectedBinding = data.bindings.find(({ id }) => id === data.selectedBindingId);
  const selectedEvent = source.data?.kind === "event" ? data.audit.events[0] : undefined;
  const title = selectedEvent
    ? governanceAuditEventLabel(selectedEvent.action)
    : source.data?.kind === "principal" && selectedPrincipal
      ? selectedPrincipal.name
      : source.data?.kind === "grant" && selectedGrant
        ? (principalName(data, selectedGrant.service_principal_id) ?? "Execution grant")
        : source.data?.kind === "binding" && selectedBinding
          ? (data.evidence.agents.find(({ id }) => id === selectedBinding.agentId)?.name ??
            "Service credential binding")
          : "Access";

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          <>
            {factorySelector}
            {!source.data && (
              <details className="min-w-0 open:basis-full">
                <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2.5 focus-visible:outline-2 focus-visible:outline-accent">
                  Jump to a section
                </summary>
                <nav
                  aria-label="Access sections"
                  className="type-secondary flex max-w-sm flex-wrap gap-x-4 gap-y-2 border-t border-border pt-2"
                >
                  <a
                    className="text-accent underline underline-offset-4"
                    href="#service-principals"
                  >
                    Service principals
                  </a>
                  <a
                    className="text-accent underline underline-offset-4"
                    href="#credential-ownership"
                  >
                    Credential bindings
                  </a>
                  <a
                    className="text-accent underline underline-offset-4"
                    href="#event-subscriptions"
                  >
                    Event subscriptions
                  </a>
                  <a className="text-accent underline underline-offset-4" href="#governance-audit">
                    Access audit
                  </a>
                  <a
                    className="text-accent underline underline-offset-4"
                    href="#access-app-connections"
                  >
                    App connections
                  </a>
                </nav>
              </details>
            )}
          </>
        }
        actionsRightOnDesktop
        className="mb-6 sm:mb-7"
        eyebrow={
          source.data ? (
            <BackLink className="hover:text-foreground" href={overviewHref}>
              Back to access
            </BackLink>
          ) : undefined
        }
        eyebrowAsPlain
        description={
          source.data
            ? `Factory: ${factory.name}`
            : "Execution grants, service principals, credential bindings, event subscriptions, and audit log for this factory."
        }
        title={title}
      />
      <div className="space-y-8">
        <GovernanceResources
          data={data}
          filters={parsed.data}
          scope={scope}
          source={source.data}
          subscriptions={subscriptions}
        />
        {!source.data && (
          <GovernanceEventSubscriptions
            key={factory.id}
            data={subscriptions}
            endpoint={`/api/workspaces/${scope.workspaceId}/factories/${factory.id}/event-subscriptions`}
          />
        )}
        <GovernanceAudit
          cursor={beforeAudit}
          data={data}
          scope={scope}
          source={source.data}
          titleUsesEvent={Boolean(selectedEvent)}
        />
        {!source.data && (
          <nav
            aria-label="OAuth settings"
            className="flex scroll-mt-24 flex-wrap gap-2 border-t border-border pt-4"
            id="access-app-connections"
          >
            <h2 className="type-section-title mb-1 basis-full">App connections</h2>
            {scope.isOperator ? (
              <Link
                className="ui-button min-h-9 scroll-mt-24"
                href={oauthClientsHref}
                id="oauth-clients"
              >
                Manage workspace OAuth clients
              </Link>
            ) : null}
            <Link
              className="ui-button min-h-9 scroll-mt-24"
              href={oauthConnectionsHref}
              id="connected-clients"
            >
              {scope.isOperator
                ? "Manage workspace app connections"
                : "Manage your app connections"}
            </Link>
          </nav>
        )}
      </div>
    </PageContainer>
  );
}

export default scopeFactoryIndex(GovernancePage, {
  async archivedEvidence({ factory, search, workspaceSlug }) {
    const keys = Object.keys(search).filter((key) => key !== "factory");
    if (keys.length !== 1 || (keys[0] !== "event" && keys[0] !== "grant")) return null;
    const kind = keys[0];
    const parsed = factoryAuditSourceSchema.safeParse({ kind, id: search[kind] });
    if (!parsed.success) return null;
    const scope = await loadGovernanceScope(workspaceSlug, factory.id, true);
    if (!scope) return null;
    const source = parsed.data;
    const data = await loadGovernance(scope, { source });
    const grant = data.grantList.selected;
    if (kind === "event" ? data.audit.events.length !== 1 : !grant) return null;
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <PageHeader
          title="Access"
          eyebrow={factory.name}
          description="Retained record · read-only"
        />
        {grant ? (
          <PageSection anchorId="execution-grants" title="Execution grant">
            <div className="ui-sheet">
              <GrantCard data={data} focused grant={grant} scope={scope} />
            </div>
          </PageSection>
        ) : (
          <GovernanceAudit data={data} scope={scope} source={source} />
        )}
      </PageContainer>
    );
  },
  resetParams: GOVERNANCE_FACTORY_RESET_PARAMS,
  route: "governance",
  title: "Access",
});
