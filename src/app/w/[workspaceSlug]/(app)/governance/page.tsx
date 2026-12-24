import type { ReactNode } from "react";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { BackLink } from "@/components/ui/back-link";
import { ButtonLink } from "@/components/ui/button";
import {
  BlockedNote,
  ContentSection,
  EmptyState,
  PAGE_WIDTH_WITH_NAV,
  SectionPanel,
} from "@/components/ui/page-sections";
import { OnThisPage, type OnThisPageGroup } from "@/components/ui/page-sections-client";
import { MetadataItem, MetadataList, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import { AccessFactorySelector } from "@/features/factory-governance/access-factory-selector";
import { AccessFormSection } from "@/features/factory-governance/access-section";
import {
  FactoryDetailsSection,
  FactoryMembersSection,
} from "@/features/factory-governance/factory-people";
import {
  ApproveGrant,
  CreateServicePrincipal,
} from "@/features/factory-governance/governance-actions";
import {
  GrantMachineTokens,
  MachineTokensBlocked,
  MachineTokensSection,
} from "@/features/factory-governance/governance-machine-tokens";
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
  CredentialDetails,
  CredentialRows,
  GrantAction,
  GrantPermissions,
  GrantRows,
  GrantUsedBy,
  PrincipalDetails,
  PrincipalRows,
  credentialName,
  grantState,
} from "@/features/factory-governance/governance-resources";
import { grantName } from "@/features/factory-governance/governance-names";
import { CopyGovernanceId } from "@/features/factory-governance/governance-fields";
import { loadGovernanceSubscriptions } from "@/features/factory-governance/governance-subscriptions-data";
import { FactoryManagementNavigation } from "@/features/settings/islands/factory-management-navigation";
import { FactoryAuditCursorError } from "@/lib/factories/audit";
import {
  factoryAuditCursorTokenSchema,
  factoryAuditSourceSchema,
  type FactoryAuditSource,
} from "@/lib/factories/audit-contracts";
import {
  personalSettingsPath,
  workspaceAppConnectionsPath,
  workspaceGovernancePath,
  workspaceOAuthClientsPath,
} from "@/lib/routes";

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

type Subscriptions = Awaited<ReturnType<typeof loadGovernanceSubscriptions>> | null;

function actionScopeOf(scope: GovernanceScope) {
  return {
    factoryId: scope.factory.id,
    workspaceId: scope.workspaceId,
    workspaceSlug: scope.workspaceSlug,
  };
}

function Sheet({ children }: { children: ReactNode }) {
  return <div className="ui-sheet min-w-0 p-4 sm:p-5">{children}</div>;
}

function SheetLine({ children }: { children: ReactNode }) {
  return <p className="type-secondary p-4 text-muted sm:p-5">{children}</p>;
}

function ApprovalForm({ data, scope }: { data: GovernanceData; scope: GovernanceScope }) {
  const { principalList } = data;
  return (
    <ApproveGrant
      key={principalList.selected?.id ?? scope.factory.id}
      isOperator={scope.isOperator}
      members={data.memberOptions
        .filter(({ active }) => active)
        .map(({ id, choiceLabel }) => ({ id, label: choiceLabel }))}
      policies={data.policyOptions}
      principals={data.principalOptions}
      repositories={data.repositoryOptions}
      scope={actionScopeOf(scope)}
      selectedPrincipal={principalList.selected?.id}
      tools={data.toolOptions}
    />
  );
}

/** Event subscriptions that depend on this exact grant version, for the revoke check. */
function grantSubscriptionDependencies(
  subscriptions: Subscriptions,
  grant: { id: string; version: number },
) {
  return (
    subscriptions?.subscriptions
      .filter(
        (subscription) =>
          subscription.authorized &&
          subscription.status !== "revoked" &&
          subscription.grantId === grant.id &&
          subscription.grantVersion === grant.version,
      )
      .map(({ name }) => `Event subscription: ${name}`) ?? []
  );
}

function eventDependenciesUnavailable(subscriptions: Subscriptions) {
  return (
    !subscriptions ||
    subscriptions.subscriptions.some(
      ({ authorized, status, grantId, grantVersion }) =>
        authorized && status !== "revoked" && (!grantId || grantVersion === undefined),
    )
  );
}

function AccessOverview({
  data,
  filters: query,
  oauthClientsHref,
  oauthConnectionsHref,
  scope,
  subscriptions,
}: {
  data: GovernanceData;
  filters: Filters;
  oauthClientsHref: string;
  oauthConnectionsHref: string;
  scope: GovernanceScope;
  subscriptions: Subscriptions;
}) {
  const { factory, workspaceSlug } = scope;
  const { bindings, canApprove, grantList, nextBinding, principalList, tokenList } = data;
  const filterHref = (
    key: "afterBinding" | "afterGrant" | "afterPrincipal" | "afterToken",
    value?: string,
  ) => workspaceGovernancePath(workspaceSlug, { factory: factory.id, ...query, [key]: value });
  const hasPrincipal = data.principalOptions.length > 0 || principalList.entries.length > 0;
  const hasGrants = grantList.entries.length > 0 || Boolean(query.afterGrant);
  // Read apart from the grant page, so a later page's grant can still issue tokens.
  const issuableGrants = data.issuableGrants
    .filter((grant) => grantState(data, grant).current && grant.command_scopes.length > 0)
    .map((grant) => ({ ...grant, label: grantName(data, grant) }));
  const tokenGrants = [
    ...grantList.entries,
    ...data.evidence.grants.filter(({ id }) => !grantList.entries.some((grant) => grant.id === id)),
  ].map((grant) => ({
    ...grant,
    href: workspaceGovernancePath(workspaceSlug, { factory: factory.id, grant: grant.id }),
    label: grantName(data, grant),
  }));
  const knownClients = [
    ...new Set(
      Object.values(data.evidence.dependencies).flatMap(
        (dependency) =>
          dependency?.entries
            .filter((entry) => entry.startsWith("OAuth client: "))
            .map((entry) => entry.slice("OAuth client: ".length)) ?? [],
      ),
    ),
  ];
  const newPrincipal = canApprove ? (
    <CreateServicePrincipal
      factoryName={factory.name}
      key={factory.id}
      primary={!hasPrincipal}
      scope={actionScopeOf(scope)}
    />
  ) : null;

  return (
    <div className="min-w-0 space-y-10">
      <ContentSection
        actions={principalList.entries.length || query.afterPrincipal ? newPrincipal : null}
        className="scroll-mt-24"
        description="The named identity this factory acts as. Grants, tokens and credentials belong to one."
        headingId="service-principals-heading"
        id="service-principals"
        title="Service principals"
      >
        {principalList.entries.length ? (
          <div className="ui-sheet min-w-0 divide-y divide-border">
            <PrincipalRows data={data} grantsPaged={Boolean(query.afterGrant)} scope={scope} />
            <ResourcePages
              href={`${filterHref("afterPrincipal")}#service-principals`}
              next={
                principalList.next &&
                `${filterHref("afterPrincipal", principalList.next)}#service-principals`
              }
              previous={Boolean(query.afterPrincipal)}
            />
          </div>
        ) : query.afterPrincipal ? (
          <div className="ui-sheet min-w-0 divide-y divide-border">
            <EmptyState
              density="compact"
              description="You’ve reached the end of the principal list."
              illustration="page-end"
              surface="embedded"
              title="No service principals on this page"
            />
            <ResourcePages href={`${filterHref("afterPrincipal")}#service-principals`} previous />
          </div>
        ) : (
          <EmptyState
            action={newPrincipal}
            description="Start here. A service principal has no access until you approve a grant for it."
            illustration="shield-idle"
            title="No service principals yet"
          />
        )}
      </ContentSection>

      <AccessFormSection
        actionLabel="Approve grant"
        after={
          <SectionPanel
            anchorId="credential-ownership"
            readOnly
            tagline="Attached in Runtime & Releases"
            title="Service credentials"
          >
            <div className="ui-sheet min-w-0 divide-y divide-border">
              {bindings.length ? (
                <CredentialRows data={data} scope={scope} />
              ) : (
                <EmptyState
                  density="compact"
                  description={
                    query.afterBinding
                      ? "You’ve seen every credential binding."
                      : "Select an approved grant in Runtime & Releases to attach one."
                  }
                  illustration={query.afterBinding ? "page-end" : "shield-idle"}
                  surface="embedded"
                  title={
                    query.afterBinding
                      ? "No more credential bindings"
                      : "No credentials attached yet"
                  }
                />
              )}
              <ResourcePages
                href={`${filterHref("afterBinding")}#credential-ownership`}
                next={
                  nextBinding && `${filterHref("afterBinding", nextBinding)}#credential-ownership`
                }
                previous={Boolean(query.afterBinding)}
              />
            </div>
          </SectionPanel>
        }
        description="What a service principal may write, read and run, and until when. Runtime & Releases and Context each need an approved grant."
        form={canApprove && hasPrincipal ? <ApprovalForm data={data} scope={scope} /> : null}
        formId="approve-grant"
        formLabel="Approve an execution grant"
        id="execution-grants"
        initiallyOpen={!hasGrants && hasPrincipal}
        primary={!hasGrants && hasPrincipal}
        title="Execution grants"
      >
        {!hasPrincipal ? (
          <div className="min-w-0 p-4 sm:p-5">
            <BlockedNote href="#service-principals" linkLabel="Go to Service principals">
              Needs a service principal first. Until a grant is approved and in a release, sessions
              use their creator’s credentials.
            </BlockedNote>
          </div>
        ) : grantList.entries.length ? (
          <GrantRows
            data={data}
            scope={scope}
            subscriptionUses={(grant) => grantSubscriptionDependencies(subscriptions, grant)}
          />
        ) : (
          <EmptyState
            density="compact"
            description={
              query.afterGrant
                ? "You’ve seen every execution grant."
                : "Until a grant is approved and in a release, sessions use their creator’s credentials."
            }
            illustration={query.afterGrant ? "page-end" : "shield-idle"}
            surface="embedded"
            title={query.afterGrant ? "No more execution grants" : "No execution grants yet"}
          />
        )}
        <ResourcePages
          href={`${filterHref("afterGrant")}#execution-grants`}
          next={grantList.next && `${filterHref("afterGrant", grantList.next)}#execution-grants`}
          previous={Boolean(query.afterGrant)}
        />
      </AccessFormSection>

      <MachineTokensSection
        asOf={data.asOf}
        blocked={<MachineTokensBlocked />}
        collapseHistory
        factoryActive={canApprove}
        factoryId={factory.id}
        footer={
          query.afterToken || tokenList.next ? (
            <ResourceLinks
              href={`${filterHref("afterToken")}#machine-tokens`}
              next={tokenList.next && `${filterHref("afterToken", tokenList.next)}#machine-tokens`}
              previous={Boolean(query.afterToken)}
            />
          ) : undefined
        }
        grants={tokenGrants}
        issuableGrants={issuableGrants}
        paged={Boolean(query.afterToken)}
        showGrant
        tokens={tokenList.entries}
        unavailable={data.tokensUnavailable}
        workspaceId={scope.workspaceId}
      />

      <ContentSection
        className="scroll-mt-24"
        description="OAuth apps that members can authorize to act for them in this factory. Clients are registered once for the whole workspace."
        headingId="access-app-connections-heading"
        id="access-app-connections"
        title="OAuth apps"
      >
        <div className="ui-sheet flex min-w-0 flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          {issuableGrants.length || knownClients.length ? (
            <p className="type-secondary min-w-0 flex-1 basis-[18rem] text-muted [overflow-wrap:anywhere]">
              {knownClients.length
                ? `Known app clients on these grants: ${knownClients.join(", ")}.`
                : "Register a client with a grant above, then members can connect it."}
            </p>
          ) : (
            <BlockedNote
              className="min-w-0 flex-1 basis-[18rem]"
              href="#execution-grants"
              linkLabel="Go to Execution grants"
            >
              A client can cover this factory once a grant here allows a machine command.
            </BlockedNote>
          )}
          <nav aria-label="OAuth settings" className="flex flex-wrap gap-2">
            {scope.isOperator ? (
              <ButtonLink
                className="ui-button scroll-mt-24"
                href={oauthClientsHref}
                id="oauth-clients"
              >
                Manage workspace OAuth clients
              </ButtonLink>
            ) : null}
            <ButtonLink
              className="ui-button scroll-mt-24"
              href={oauthConnectionsHref}
              id="connected-clients"
            >
              {scope.isOperator ? "Manage member app connections" : "Manage my connected apps"}
            </ButtonLink>
          </nav>
        </div>
      </ContentSection>

      <GovernanceEventSubscriptions
        key={factory.id}
        data={subscriptions}
        endpoint={`/api/workspaces/${scope.workspaceId}/factories/${factory.id}/event-subscriptions`}
      />
    </div>
  );
}

/**
 * `SectionNavLayout` with a 220px list column, so "Event subscriptions" fits
 * beside its "1 to verify" badge.
 */
function AccessNavLayout({ children, nav }: { children: ReactNode; nav: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-8 gap-y-4 lg:grid-cols-[220px_minmax(0,1fr)]">
      {nav}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Paging links as the last row of a sheet; nothing when there is one page. */
function ResourcePages(props: { href: string; next?: string | null; previous: boolean }) {
  if (!props.previous && !props.next) return null;
  return (
    <div className="min-w-0 px-4 pb-3 sm:px-5">
      <GovernanceResourcePages {...props} />
    </div>
  );
}

function ResourceLinks(props: { href: string; next?: string | null; previous: boolean }) {
  return <GovernanceResourcePages {...props} />;
}

function onThisPageGroups(data: GovernanceData, subscriptions: Subscriptions): OnThisPageGroup[] {
  const states = data.grantList.entries.map((grant) => grantState(data, grant));
  const blocked = states.filter((state) => state.blocked).length;
  const expiring = states.filter((state) => state.expiring && !state.blocked).length;
  const toVerify =
    subscriptions?.subscriptions.filter(
      ({ authorized, status }) => authorized && status === "pending",
    ).length ?? 0;
  return [
    { label: "People access", items: [{ id: "factory-members", label: "Members" }] },
    {
      label: "Machine access",
      items: [
        { id: "service-principals", label: "Service principals" },
        {
          id: "execution-grants",
          label: "Execution grants",
          badge: blocked
            ? { tone: "issue", text: `${blocked} blocked` }
            : expiring
              ? { tone: "warning", text: `${expiring} expiring` }
              : undefined,
        },
      ],
    },
    {
      label: "Calls in",
      items: [
        { id: "machine-tokens", label: "Machine tokens" },
        { id: "access-app-connections", label: "OAuth apps" },
      ],
    },
    {
      label: "Calls out",
      items: [
        {
          id: "event-subscriptions",
          label: "Event subscriptions",
          badge: toVerify ? { tone: "warning", text: `${toVerify} to verify` } : undefined,
        },
      ],
    },
    { label: "Record", items: [{ id: "governance-audit", label: "Access audit" }] },
    { label: "Factory", items: [{ id: "factory-details", label: "Details" }] },
  ];
}

function RecordDetails({
  data,
  filters: query,
  scope,
  source,
  subscriptions,
}: {
  data: GovernanceData;
  filters: Filters;
  scope: GovernanceScope;
  source: FactoryAuditSource;
  subscriptions: Subscriptions;
}) {
  const { factory, workspaceSlug } = scope;
  const { canApprove, grantList, principalList } = data;
  switch (source.kind) {
    case "principal": {
      const principal = principalList.selected;
      if (!principal)
        return (
          <DetailsSection id="service-principal">
            <Sheet>
              <p className="type-secondary text-muted">This service principal is unavailable.</p>
            </Sheet>
          </DetailsSection>
        );
      const approved = grantList.entries.some(
        (grant) => grant.service_principal_id === principal.id && grantState(data, grant).current,
      );
      return (
        <AccessFormSection
          actionLabel="Approve grant"
          form={canApprove ? <ApprovalForm data={data} scope={scope} /> : null}
          formId="approve-grant"
          formLabel="Approve an execution grant"
          formPosition="end"
          id="service-principal"
          primary={!approved}
          title="Details"
        >
          <PrincipalDetails data={data} principal={principal} scope={scope} />
        </AccessFormSection>
      );
    }
    case "grant": {
      const grant = grantList.selected;
      if (!grant)
        return (
          <DetailsSection id="execution-grants" title="Permissions">
            <Sheet>
              <p className="type-secondary text-muted">This execution grant is unavailable.</p>
            </Sheet>
          </DetailsSection>
        );
      const state = grantState(data, grant);
      const eventDependencies = grantSubscriptionDependencies(subscriptions, grant);
      const unavailable = eventDependenciesUnavailable(subscriptions);
      return (
        <>
          <ContentSection
            actions={
              <GrantAction
                data={data}
                eventDependencies={eventDependencies}
                eventDependenciesUnavailable={unavailable}
                grant={grant}
                scope={scope}
              />
            }
            className="scroll-mt-24"
            description={<Status label={state.status.label} value={state.status.value} />}
            headingId="execution-grants-heading"
            id="execution-grants"
            title="Permissions"
          >
            <div className="ui-sheet min-w-0">
              <GrantPermissions data={data} grant={grant} scope={scope} />
            </div>
            <GrantUsedBy
              data={data}
              eventDependencies={eventDependencies}
              eventDependenciesUnavailable={unavailable}
              grant={grant}
              scope={scope}
            />
          </ContentSection>
          {canApprove ? (
            <GrantMachineTokens
              key={`${source.id}:${grant.version}:${query.afterToken ?? ""}`}
              asOf={data.asOf}
              factoryActive={canApprove}
              factoryId={factory.id}
              footer={
                query.afterToken || data.tokenList.next ? (
                  <ResourceLinks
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
                ) : undefined
              }
              grant={grant}
              paged={Boolean(query.afterToken)}
              tokens={data.tokenList.entries}
              workspaceId={scope.workspaceId}
            />
          ) : null}
        </>
      );
    }
    case "binding": {
      const binding = data.bindings.find(({ id }) => id === data.selectedBindingId);
      return (
        <DetailsSection id="credential-ownership">
          <div className="ui-sheet min-w-0">
            {binding ? (
              <CredentialDetails credential={binding} data={data} scope={scope} />
            ) : (
              <SheetLine>This credential binding is unavailable.</SheetLine>
            )}
          </div>
        </DetailsSection>
      );
    }
    case "actor": {
      const actor = data.memberOptions.find(({ id }) => id === source.id);
      return (
        <DetailsSection id="actor-details">
          <Sheet>
            <MetadataList>
              <MetadataItem
                label="Workspace member"
                value={actor?.label ?? "Workspace member unavailable"}
              />
              <MetadataItem
                label="Member ID"
                monospace
                value={<CopyGovernanceId label="Member ID" value={source.id} />}
              />
            </MetadataList>
          </Sheet>
        </DetailsSection>
      );
    }
    case "mcp-binding": {
      const { agent, binding, revision } = mcpBindingRecord(data, source.id);
      return (
        <DetailsSection id="mcp-binding-details">
          <Sheet>
            {binding || data.audit.events.length || query.beforeAudit ? (
              <MetadataList>
                <MetadataItem label="Agent" value={agent?.name ?? "Historical agent unavailable"} />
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
          </Sheet>
        </DetailsSection>
      );
    }
    case "event":
      return null;
  }
}

function DetailsSection({
  children,
  id,
  title = "Details",
}: {
  children: ReactNode;
  id: string;
  title?: string;
}) {
  return (
    <ContentSection className="scroll-mt-24" headingId={`${id}-heading`} id={id} title={title}>
      {children}
    </ContentSection>
  );
}

function mcpBindingRecord(data: GovernanceData, id: string) {
  const binding = data.evidence.mcpBindings.find((row) => row.id === id);
  const revision = data.evidence.toolRevisions.find((row) => row.id === binding?.tool_revision_id);
  const agent = data.evidence.agents.find((row) => row.id === binding?.factory_agent_id);
  return { agent, binding, revision };
}

/** The detail view's title and the line beneath it. */
function recordHeading(
  data: GovernanceData,
  source: FactoryAuditSource,
  factoryName: string,
): { title: string; description: string } {
  switch (source.kind) {
    case "event": {
      const event = data.audit.events[0];
      return {
        title: event ? governanceAuditEventLabel(event.action) : "Audit event",
        description: `Audit event · ${factoryName}`,
      };
    }
    case "principal":
      return {
        title: data.principalList.selected?.name ?? "Service principal",
        description: `Service principal · ${factoryName}`,
      };
    case "grant": {
      const grant = data.grantList.selected;
      return {
        title: grant ? grantName(data, grant) : "Execution grant",
        description: grant
          ? `Execution grant v${grant.version} · ${factoryName}`
          : `Execution grant · ${factoryName}`,
      };
    }
    case "binding": {
      const binding = data.bindings.find(({ id }) => id === data.selectedBindingId);
      return {
        title: binding ? credentialName(data, binding) : "Service credential",
        description: `Service credential · ${factoryName}`,
      };
    }
    case "actor":
      return {
        title: data.memberOptions.find(({ id }) => id === source.id)?.label ?? "Workspace member",
        description: `Workspace member · ${factoryName}`,
      };
    case "mcp-binding": {
      const { agent, revision } = mcpBindingRecord(data, source.id);
      return {
        title:
          agent && revision
            ? `${agent.name} · ${revision.factory_mcp_servers.name}`
            : "MCP credential binding",
        description: `MCP credential binding · ${factoryName}`,
      };
    }
  }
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
          <ButtonLink
            className="ui-button"
            href={personalSettingsPath(workspaceSlug, "connected-apps")}
          >
            Manage my connected apps
          </ButtonLink>
        </div>
      </PageContainer>
    );
  }
  if (!scope)
    return (
      <FactoryUnavailable
        actions={
          <AccessFactorySelector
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
    <AccessFactorySelector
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

  const oauthClientsHref = workspaceOAuthClientsPath(workspaceSlug, { afterOAuthClient });
  const oauthConnectionsHref = scope.isOperator
    ? workspaceAppConnectionsPath(workspaceSlug, { afterOAuthGrant })
    : personalSettingsPath(workspaceSlug, "connected-apps", { afterOAuthGrant });

  const heading = source.data ? recordHeading(data, source.data, factory.name) : null;
  const audit = (
    <GovernanceAudit
      cursor={beforeAudit}
      data={data}
      scope={scope}
      source={source.data}
      titleUsesEvent={source.data?.kind === "event" && data.audit.events.length > 0}
    />
  );

  if (!heading) {
    return (
      // Holds factory switches while a member or details edit is unsaved.
      <FactoryManagementNavigation>
        <PageContainer className={PAGE_WIDTH_WITH_NAV}>
          <PageHeader
            actions={factorySelector}
            actionsRightOnDesktop
            className="mb-8 sm:mb-10"
            description="Who can work in this factory, what it may do on its own, and how outside systems reach it."
            title="Access"
          />
          <AccessNavLayout nav={<OnThisPage groups={onThisPageGroups(data, subscriptions)} />}>
            <div className="min-w-0 space-y-10">
              <FactoryMembersSection scope={scope} />
              <AccessOverview
                data={data}
                filters={parsed.data}
                oauthClientsHref={oauthClientsHref}
                oauthConnectionsHref={oauthConnectionsHref}
                scope={scope}
                subscriptions={subscriptions}
              />
              {audit}
              <FactoryDetailsSection scope={scope} />
            </div>
          </AccessNavLayout>
        </PageContainer>
      </FactoryManagementNavigation>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-8 sm:mb-10"
        description={heading.description}
        eyebrow={
          <BackLink className="hover:text-foreground" href={overviewHref}>
            Back to access
          </BackLink>
        }
        eyebrowAsPlain
        title={heading.title}
      />
      <div className="min-w-0 space-y-10">
        <RecordDetails
          data={data}
          filters={parsed.data}
          scope={scope}
          source={source.data!}
          subscriptions={subscriptions}
        />
        {audit}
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
      <PageContainer>
        <PageHeader
          className="mb-8 sm:mb-10"
          description="Retained record · read-only"
          eyebrow={factory.name}
          title="Access"
        />
        {grant ? (
          <ContentSection
            description={
              <Status
                label={grantState(data, grant).status.label}
                value={grantState(data, grant).status.value}
              />
            }
            headingId="execution-grants-heading"
            id="execution-grants"
            title="Permissions"
          >
            <div className="ui-sheet min-w-0">
              <GrantPermissions data={data} grant={grant} scope={scope} />
            </div>
          </ContentSection>
        ) : (
          <GovernanceAudit data={data} scope={scope} source={source} />
        )}
      </PageContainer>
    );
  },
  picker: "guarded",
  resetParams: GOVERNANCE_FACTORY_RESET_PARAMS,
  route: "governance",
  title: "Access",
});
