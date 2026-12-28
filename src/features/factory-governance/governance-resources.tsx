import Link from "next/link";

import { plural } from "@/components/insights/format";
import { ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { CopyableValue } from "@/components/ui/copyable-value";
import { ListRow, SectionPanel } from "@/components/ui/page-sections";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { Status, type StatusValue } from "@/components/ui/status";
import { RevokeGrant } from "@/features/factory-governance/governance-actions";
import { governancePolicy } from "./governance-evidence-data";
import { GrantScopeSummary } from "./governance-grant-summary";
import { grantName, principalName, repositoryName, toolName } from "./governance-names";
import type {
  GovernanceData,
  GovernanceScope,
} from "@/features/factory-governance/governance-data";
import {
  GovernanceDate,
  GovernanceResourceLink,
  GovernanceTime,
} from "@/features/factory-governance/governance-resource-link";
import { releaseLabel } from "@/lib/factory-definitions/release-labels";
import { factoryCommandLabels } from "@/lib/factory-machine-tokens/contracts";
import {
  workspaceAgentDetailPath,
  workspaceFactoryDefinitionPath,
  workspaceGovernancePath,
} from "@/lib/routes";
import { joinWithAnd } from "@/lib/utils";

type ScopeProps = { scope: GovernanceScope; data: GovernanceData };
type MemberLinkProps = {
  scope: Pick<GovernanceScope, "workspaceSlug"> & {
    factory: Pick<GovernanceScope["factory"], "id" | "status">;
  };
  data: Pick<GovernanceData, "memberOptions">;
};
type Grant = GovernanceData["grantList"]["entries"][number];
type Principal = GovernanceData["principalList"]["entries"][number];
type Credential = GovernanceData["bindings"][number];

/** A grant this close to expiry shows "Expires in N days" and a warning on the page. */
export const GRANT_EXPIRY_WARNING_DAYS = 14;
const day = 24 * 60 * 60 * 1000;

function actorLabel(data: MemberLinkProps["data"], memberId: string | null) {
  return (
    data.memberOptions.find(({ id }) => id === memberId)?.label ?? "Workspace member unavailable"
  );
}

function MemberLink({ scope, data, id }: MemberLinkProps & { id: string }) {
  return (
    <GovernanceResourceLink
      archived={scope.factory.status === "archived"}
      factoryId={scope.factory.id}
      source={{ kind: "actor", id }}
      workspaceSlug={scope.workspaceSlug}
    >
      {actorLabel(data, id)}
    </GovernanceResourceLink>
  );
}

function PrincipalLink({ scope, data, id }: ScopeProps & { id: string }) {
  return (
    <GovernanceResourceLink
      archived={scope.factory.status === "archived"}
      factoryId={scope.factory.id}
      source={{ kind: "principal", id }}
      workspaceSlug={scope.workspaceSlug}
    >
      {principalName(data, id) ?? "Service principal unavailable"}
    </GovernanceResourceLink>
  );
}

function sourceHref(scope: GovernanceScope, query: Record<string, string>) {
  return workspaceGovernancePath(scope.workspaceSlug, { factory: scope.factory.id, ...query });
}

/* ---------- Grants ---------- */

/** The grant's effective state, as named by its Status pill. */
export function grantState(data: GovernanceData, grant: Grant) {
  const revoked = Boolean(grant.revoked_at);
  const expiresIn = Date.parse(grant.expires_at) - data.asOf;
  const expired = expiresIn <= 0;
  const authority = data.authority?.grantId === grant.id ? data.authority : null;
  const blocked = Boolean(
    authority && (revoked || expired || authority.grantVersion !== grant.version),
  );
  const days = Math.ceil(expiresIn / day);
  const expiring = !revoked && !expired && days <= GRANT_EXPIRY_WARNING_DAYS;
  const status: { label: string; value: StatusValue } = revoked
    ? { label: "Revoked", value: "canceled" }
    : expired
      ? { label: "Expired", value: "canceled" }
      : blocked
        ? { label: "Blocked", value: "blocked" }
        : expiring
          ? { label: `Expires in ${plural(days, "day")}`, value: "needs_attention" }
          : { label: "Approved", value: "healthy" };
  return { authority, blocked, expired, expiring, revoked, status, current: !revoked && !expired };
}

function grantScopeLine(data: GovernanceData, grant: Grant) {
  const repository = (id: string) => repositoryName(data, id) ?? "Repository unavailable";
  return [
    `Writes ${repository(grant.github_repository_id)}`,
    grant.read_context_repository_ids.length
      ? `reads ${grant.read_context_repository_ids.map(repository).join(", ")}`
      : null,
    grant.tool_ids.length ? plural(grant.tool_ids.length, "tool operation") : null,
    grant.command_scopes.length ? plural(grant.command_scopes.length, "machine command") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * What uses a grant, from the page's partial dependency check: the release that
 * pins it, then tokens, app clients and credentials. Never a guaranteed total.
 */
function knownUses(data: GovernanceData, grant: Grant, eventDependencies: string[] = []) {
  const entries = data.evidence.dependencies[grant.id]?.entries ?? [];
  const count = (prefix: string) => entries.filter((entry) => entry.startsWith(prefix)).length;
  const authority = data.authority;
  const release =
    authority?.grantId === grant.id && authority.grantVersion === grant.version
      ? releaseLabel(authority.activationNumber)
      : null;
  const tokens = count("Machine token:");
  const clients = count("OAuth client:");
  const credentials = count("Credential binding:");
  return [
    release,
    tokens ? plural(tokens, "machine token") : null,
    clients ? plural(clients, "app client") : null,
    credentials ? plural(credentials, "service credential") : null,
    eventDependencies.length ? plural(eventDependencies.length, "event subscription") : null,
  ].filter((part): part is string => Boolean(part));
}

function replacementHref(scope: GovernanceScope, data: GovernanceData, grant: Grant) {
  return `${sourceHref(scope, {
    ...(principalName(data, grant.service_principal_id)
      ? { principal: grant.service_principal_id }
      : {}),
  })}#approve-grant`;
}

/** Known event subscriptions on a grant's exact version, from the page's subscription read. */
type SubscriptionUses = (grant: Grant) => string[];

function GrantRow({
  scope,
  data,
  grant,
  subscriptionUses,
  eventDependenciesUnavailable,
}: ScopeProps & {
  grant: Grant;
  subscriptionUses?: SubscriptionUses;
  eventDependenciesUnavailable?: boolean;
}) {
  const state = grantState(data, grant);
  const uses = state.current ? knownUses(data, grant, subscriptionUses?.(grant)) : [];
  const usesText = uses.length
    ? `Known uses: ${joinWithAnd(uses)}`
    : eventDependenciesUnavailable || data.evidence.dependencies[grant.id]?.readFailed
      ? "Uses couldn’t be checked"
      : "No known uses";
  const facts = state.current
    ? [
        <>
          Expires <GovernanceDate value={grant.expires_at} /> · {usesText}
        </>,
      ]
    : [
        <>
          {grant.revoked_at ? (
            <>
              Revoked <GovernanceDate value={grant.revoked_at} />
              {grant.revoked_by_member_id
                ? ` by ${actorLabel(data, grant.revoked_by_member_id)}`
                : ""}
              {grant.revocation_reason ? ` · ${grant.revocation_reason}` : ""}
            </>
          ) : (
            <>
              Expired <GovernanceDate value={grant.expires_at} />
            </>
          )}
        </>,
      ];
  return (
    <ListRow
      details={[grantScopeLine(data, grant), ...facts]}
      href={sourceHref(scope, { grant: grant.id })}
      name={grantName(data, grant)}
      status={
        <>
          <Status compact label={state.status.label} value={state.status.value} />
          <span className="type-annotation font-mono text-muted">v{grant.version}</span>
        </>
      }
      trailing={
        data.canApprove && state.blocked ? (
          <ButtonAnchor className="ui-button" href={replacementHref(scope, data, grant)}>
            Set up a replacement grant
          </ButtonAnchor>
        ) : undefined
      }
    />
  );
}

/** Grant rows: current grants first, revoked and expired ones collapsed at the end. */
export function GrantRows({
  scope,
  data,
  subscriptionUses,
  eventDependenciesUnavailable,
}: ScopeProps & {
  subscriptionUses?: SubscriptionUses;
  eventDependenciesUnavailable?: boolean;
}) {
  const grants = data.grantList.entries;
  const current = grants.filter((grant) => grantState(data, grant).current);
  const history = grants.filter((grant) => !grantState(data, grant).current);
  return (
    <ul aria-label="Execution grants" className="divide-y divide-border">
      {current.map((grant) => (
        <GrantRow
          data={data}
          grant={grant}
          key={grant.id}
          scope={scope}
          subscriptionUses={subscriptionUses}
          eventDependenciesUnavailable={eventDependenciesUnavailable}
        />
      ))}
      {history.length ? (
        <li>
          <details>
            <summary className="type-secondary w-fit cursor-pointer px-4 py-3 text-muted sm:px-5">
              {history.length} revoked or expired {history.length === 1 ? "grant" : "grants"}
              {data.grantList.next ? " on this page" : ""}
            </summary>
            <ul className="divide-y divide-border border-t border-border">
              {history.map((grant) => (
                <GrantRow
                  data={data}
                  grant={grant}
                  key={grant.id}
                  scope={scope}
                  subscriptionUses={subscriptionUses}
                  eventDependenciesUnavailable={eventDependenciesUnavailable}
                />
              ))}
            </ul>
          </details>
        </li>
      ) : null}
    </ul>
  );
}

/** The grant's full permissions, on the grant view and the retained archived view. */
export function GrantPermissions({ scope, data, grant }: ScopeProps & { grant: Grant }) {
  const policy = data.evidence.policies.find(({ id }) => id === grant.execution_policy_revision_id);
  const repository = (id: string) => repositoryName(data, id) ?? "Repository unavailable";
  return (
    <div className="min-w-0 space-y-4 p-4 sm:p-5">
      <GrantScopeSummary
        commands={grant.command_scopes.map((command) => factoryCommandLabels[command])}
        expires={<GovernanceTime value={grant.expires_at} />}
        payer={<MemberLink scope={scope} data={data} id={grant.budget_payer_member_id} />}
        policy={policy && governancePolicy(policy)}
        principal={<PrincipalLink scope={scope} data={data} id={grant.service_principal_id} />}
        readOnly={grant.read_context_repository_ids.map(repository)}
        tools={grant.tool_ids.map((id) => toolName(data, id) ?? "Tool operation unavailable")}
        writable={repository(grant.github_repository_id)}
      />
      <MetadataList>
        <MetadataItem label="Grant version" value={grant.version} />
        <MetadataItem
          label="Approved by"
          value={<MemberLink scope={scope} data={data} id={grant.approved_by_member_id} />}
        />
        <MetadataItem label="Approved at" value={<GovernanceTime value={grant.approved_at} />} />
        {grant.revoked_by_member_id && (
          <MetadataItem
            label="Revoked by"
            value={<MemberLink scope={scope} data={data} id={grant.revoked_by_member_id} />}
          />
        )}
        {grant.revoked_at && (
          <MetadataItem label="Revoked at" value={<GovernanceTime value={grant.revoked_at} />} />
        )}
        {grant.revocation_reason && (
          <MetadataItem
            label="Revocation reason"
            value={<span className="[overflow-wrap:anywhere]">{grant.revocation_reason}</span>}
          />
        )}
      </MetadataList>
    </div>
  );
}

/**
 * The grant view's header actions: revoke a live grant, and set up a
 * replacement once it stopped or is blocked.
 */
export function GrantAction({
  scope,
  data,
  grant,
  eventDependencies = [],
  eventDependenciesUnavailable,
}: ScopeProps & {
  grant: Grant;
  eventDependencies?: string[];
  eventDependenciesUnavailable?: boolean;
}) {
  if (!data.canApprove) return null;
  const state = grantState(data, grant);
  const replacement = (
    <ButtonAnchor className="ui-button" href={replacementHref(scope, data, grant)}>
      Set up a replacement grant
    </ButtonAnchor>
  );
  if (state.revoked || state.expired) return replacement;
  const dependencyPreview = data.evidence.dependencies[grant.id];
  const revoke = (
    <RevokeGrant
      key={grant.version}
      eventDependenciesUnavailable={eventDependenciesUnavailable}
      dependencies={[...new Set([...(dependencyPreview?.entries ?? []), ...eventDependencies])]}
      dependencyLookup={
        dependencyPreview ? (dependencyPreview.readFailed ? "failed" : "checked") : "not-checked"
      }
      grantId={grant.id}
      pinned={state.authority?.grantVersion === grant.version}
      scope={{
        factoryId: scope.factory.id,
        workspaceId: scope.workspaceId,
        workspaceSlug: scope.workspaceSlug,
      }}
      target={grantName(data, grant)}
      version={grant.version}
    />
  );
  // A blocked grant is still live: it keeps Revoke beside the replacement link.
  return state.blocked ? (
    <div className="flex flex-wrap items-center gap-2">
      {replacement}
      {revoke}
    </div>
  ) : (
    revoke
  );
}

/**
 * Read-only "Used by" panel on the grant view: what the release, tokens, app
 * clients, credentials and subscriptions known to depend on this grant are,
 * with the next step when nothing uses it yet.
 */
export function GrantUsedBy({
  scope,
  data,
  grant,
  eventDependencies = [],
  eventDependenciesUnavailable,
}: ScopeProps & {
  grant: Grant;
  eventDependencies?: string[];
  eventDependenciesUnavailable?: boolean;
}) {
  const state = grantState(data, grant);
  const authority = state.authority;
  const dependencyPreview = data.evidence.dependencies[grant.id];
  const entries = [...new Set([...(dependencyPreview?.entries ?? []), ...eventDependencies])];
  const definitionHref = (anchor: string) =>
    `${workspaceFactoryDefinitionPath(scope.workspaceSlug, {
      factory: scope.factory.id,
      revision: authority?.definitionRevisionId,
    })}#${anchor}`;
  const caveats = [
    dependencyPreview?.readFailed
      ? "Couldn’t load some machine token or OAuth dependency information."
      : null,
    eventDependenciesUnavailable ? "Couldn’t check some event subscription dependencies." : null,
  ].filter(Boolean);
  // Only a complete read may claim no known uses. Service credentials aren't
  // read on the grant view, so even then the claim is "no known uses".
  const unused =
    !authority &&
    entries.length === 0 &&
    Boolean(dependencyPreview) &&
    !dependencyPreview?.readFailed &&
    !eventDependenciesUnavailable;

  return (
    <SectionPanel
      readOnly
      tagline="A partial check. It may miss dependencies on other pages."
      title="Used by"
    >
      <div className="ui-sheet min-w-0 space-y-3 p-4 sm:p-5">
        {authority ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="type-secondary text-foreground">
              {state.blocked
                ? `New sessions can’t start: ${releaseLabel(authority.activationNumber)} uses grant v${authority.grantVersion}.`
                : `${releaseLabel(authority.activationNumber)} uses grant v${authority.grantVersion}.`}
            </p>
            {scope.isOperator && (
              <ButtonLink className="ui-button" href={definitionHref("execution-profile")}>
                Review admission readiness
              </ButtonLink>
            )}
          </div>
        ) : null}
        {state.blocked || (state.revoked && data.canApprove) ? (
          <p className="type-secondary text-muted">
            {state.blocked
              ? scope.isOperator
                ? "Approve a replacement grant, then publish a release that uses it."
                : "Approve a replacement grant, then ask a workspace owner or admin to publish a release that uses it."
              : "If this grant is still needed, approve a replacement before reconnecting its integrations."}
          </p>
        ) : null}
        {entries.length ? (
          <ul aria-label="Known dependencies" className="type-secondary list-disc space-y-1 pl-5">
            {entries.map((entry) => (
              <li className="[overflow-wrap:anywhere]" key={entry}>
                {entry}
              </li>
            ))}
          </ul>
        ) : !dependencyPreview ? (
          <p className="type-secondary text-muted">
            {state.current
              ? "Dependency details weren’t checked for this grant."
              : "Dependencies aren’t checked for a revoked or expired grant."}
          </p>
        ) : unused ? (
          <p className="type-secondary text-muted">
            No known uses. Service credentials aren’t checked here.
          </p>
        ) : null}
        {caveats.map((caveat) => (
          <p className="type-secondary text-muted" key={caveat}>
            {caveat}
          </p>
        ))}
        {unused && state.current && data.canApprove ? (
          <div className="flex flex-wrap gap-2">
            {scope.isOperator ? (
              <ButtonLink className="ui-button" href={definitionHref("execution-profile")}>
                Select this grant in Runtime &amp; Releases
              </ButtonLink>
            ) : null}
            {grant.command_scopes.length ? (
              <ButtonAnchor className="ui-button" href="#machine-tokens">
                Create a machine token
              </ButtonAnchor>
            ) : null}
          </div>
        ) : null}
      </div>
    </SectionPanel>
  );
}

/* ---------- Service principals ---------- */

export function PrincipalRows({
  scope,
  data,
  grantsPaged = false,
}: ScopeProps & { grantsPaged?: boolean }) {
  // Counts are shown only when every grant is on this page (the first page, with
  // no next page), so they are totals.
  const countable = !data.grantList.next && !grantsPaged;
  return (
    <ul aria-label="Service principals" className="divide-y divide-border">
      {data.principalList.entries.map((principal) => {
        const approved = data.grantList.entries.filter(
          (grant) => grant.service_principal_id === principal.id && grantState(data, grant).current,
        ).length;
        return (
          <ListRow
            details={[
              <>
                Created by {actorLabel(data, principal.created_by_member_id)} ·{" "}
                <GovernanceDate value={principal.created_at} />
              </>,
            ]}
            href={sourceHref(scope, { principal: principal.id })}
            key={principal.id}
            name={principal.name}
            status={
              <span className="type-annotation font-mono text-muted" translate="no">
                {principal.slug}
              </span>
            }
            trailing={countable ? plural(approved, "approved grant") : undefined}
          />
        );
      })}
    </ul>
  );
}

export function PrincipalDetails({
  scope,
  data,
  principal,
}: MemberLinkProps & {
  principal: Principal;
}) {
  return (
    <div className="min-w-0 p-4 sm:p-5">
      <MetadataList>
        <MetadataItem label="Identifier" value={principal.slug} monospace />
        <MetadataItem
          label="Created by"
          value={<MemberLink scope={scope} data={data} id={principal.created_by_member_id} />}
        />
        <MetadataItem label="Created" value={<GovernanceTime value={principal.created_at} />} />
        <MetadataItem
          label="Principal ID"
          monospace
          value={<CopyableValue label="Principal ID" value={principal.id} />}
        />
      </MetadataList>
    </div>
  );
}

/* ---------- Service credentials ---------- */

const credentialStatuses: Record<string, { label: string; value: StatusValue }> = {
  ready: { label: "Ready", value: "healthy" },
  revoked: { label: "Revoked", value: "canceled" },
  grant_unavailable: { label: "Grant unavailable", value: "blocked" },
  missing: { label: "Saved secret unavailable", value: "needs_attention" },
};

function credentialStatus(status: string) {
  return credentialStatuses[status] ?? { label: "Unavailable", value: "blocked" as const };
}

export function credentialName(data: GovernanceData, credential: Credential) {
  const agent =
    data.evidence.agents.find(({ id }) => id === credential.agentId)?.name ?? "Agent unavailable";
  return `${agent} · ${credential.provider}`;
}

function credentialsHref(scope: GovernanceScope, data: GovernanceData) {
  return `${workspaceFactoryDefinitionPath(scope.workspaceSlug, {
    factory: scope.factory.id,
    revision: data.authority?.definitionRevisionId,
  })}#service-credentials`;
}

export function CredentialRows({ scope, data }: ScopeProps) {
  return (
    <ul aria-label="Service credentials" className="divide-y divide-border">
      {data.bindings.map((credential) => {
        const grant = data.evidence.grants.find(({ id }) => id === credential.grantId);
        const status = credentialStatus(credential.status);
        const published = data.authority?.bindingId === credential.id;
        return (
          <ListRow
            details={[
              <>
                {grant ? grantName(data, grant) : "Execution grant unavailable"}
                {grant ? ` · Grant v${grant.version}` : ""}
                {credential.rotatedAt ? (
                  <>
                    {" · Secret updated "}
                    <GovernanceDate value={credential.rotatedAt} />
                  </>
                ) : null}
                {credential.revokedAt ? (
                  <>
                    {" · Revoked "}
                    <GovernanceDate value={credential.revokedAt} />
                  </>
                ) : null}
              </>,
            ]}
            href={sourceHref(scope, { binding: credential.id })}
            key={credential.id}
            name={credentialName(data, credential)}
            status={<Status compact label={status.label} value={status.value} />}
            trailing={
              published && scope.isOperator ? (
                <ButtonLink className="ui-button" href={credentialsHref(scope, data)}>
                  Open in Runtime &amp; Releases
                </ButtonLink>
              ) : undefined
            }
          />
        );
      })}
    </ul>
  );
}

export function CredentialDetails({
  scope,
  data,
  credential,
}: ScopeProps & {
  credential: Credential;
}) {
  const agent =
    data.evidence.agents.find(({ id }) => id === credential.agentId)?.name ?? "Agent unavailable";
  const grant = data.evidence.grants.find(({ id }) => id === credential.grantId);
  const status = credentialStatus(credential.status);
  const published = data.authority?.bindingId === credential.id;
  return (
    <div className="min-w-0 space-y-4 p-4 sm:p-5">
      <Status label={status.label} value={status.value} />
      <MetadataList>
        <MetadataItem
          label="Service principal"
          value={<PrincipalLink scope={scope} data={data} id={credential.principalId} />}
        />
        <MetadataItem
          label="Execution grant"
          value={
            <GovernanceResourceLink
              factoryId={scope.factory.id}
              source={{ kind: "grant", id: credential.grantId }}
              workspaceSlug={scope.workspaceSlug}
            >
              {grant ? grantName(data, grant) : "Execution grant unavailable"}
            </GovernanceResourceLink>
          }
        />
        <MetadataItem
          label="Agent"
          value={
            <Link
              className="font-medium underline underline-offset-4"
              href={workspaceAgentDetailPath(scope.workspaceSlug, credential.agentId, {
                factory: scope.factory.id,
              })}
            >
              {agent}
            </Link>
          }
        />
        <MetadataItem
          label="Harness"
          value={
            credential.openCodeProviderId
              ? `${credential.provider} · ${credential.openCodeProviderId}`
              : credential.provider
          }
        />
        <MetadataItem label="Binding version" value={credential.version} />
        <MetadataItem label="Attached at" value={<GovernanceTime value={credential.createdAt} />} />
        {credential.materialRevision != null && (
          <MetadataItem label="Secret revision" value={credential.materialRevision} />
        )}
        {credential.rotatedAt && (
          <MetadataItem
            label="Secret last updated"
            value={<GovernanceTime value={credential.rotatedAt} />}
          />
        )}
        {credential.revokedAt && (
          <MetadataItem
            label="Revoked at"
            value={<GovernanceTime value={credential.revokedAt} />}
          />
        )}
        <MetadataItem
          label="Binding ID"
          monospace
          value={<CopyableValue label="Binding ID" value={credential.id} />}
        />
      </MetadataList>
      {published && scope.isOperator && (
        <ButtonLink className="ui-button" href={credentialsHref(scope, data)}>
          Open service credentials in Runtime &amp; Releases
        </ButtonLink>
      )}
    </div>
  );
}
