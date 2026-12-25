import "server-only";

import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import {
  activeFactoryOptions,
  resolveGovernanceFactorySelection,
} from "@/features/factories/factory-selection";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { readFactoryAuditPage, type FactoryAuditSource } from "@/lib/factories/audit";
import { loadFactoryDefinitionRepositories } from "@/lib/factory-definitions/authority";
import {
  selectCurrentFactoryActivation,
  selectStoredFactoryDefinition,
} from "@/lib/factory-definitions/storage";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import { mcpOperationScopeId } from "@/lib/factory-mcp/manifest";
import { readPages } from "@/lib/supabase/read-pages";
import { governancePolicy, loadGovernanceEvidence } from "./governance-evidence-data";
import { auditDetailSchema } from "./governance-audit-detail";

const pageSize = 20;
const principalColumns = "id, name, slug, created_by_member_id, created_at";
const grantColumns =
  "id, service_principal_id, github_repository_id, read_context_repository_ids, tool_ids, command_scopes, execution_policy_revision_id, budget_payer_member_id, expires_at, version, approved_by_member_id, approved_at, revoked_at, revoked_by_member_id, revocation_reason";

export async function loadGovernanceScope(
  workspaceSlug: string,
  factoryQuery?: string | string[],
  exactArchived = false,
) {
  const [{ currentMember, supabase, user, workspace }, factories] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const selection = resolveGovernanceFactorySelection(
    exactArchived && typeof factoryQuery === "string" ? factories : activeFactoryOptions(factories),
    factoryQuery,
  );
  if (selection.kind !== "factory") return null;
  return {
    factory: selection.factory,
    supabase,
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
    actorUserId: user.id,
    actorMemberId: currentMember.id,
    isOperator: isWorkspaceOperator(currentMember),
  };
}

type Scope = NonNullable<Awaited<ReturnType<typeof loadGovernanceScope>>>;

async function loadCurrentAuthority(scope: Scope) {
  const { factory, supabase, workspaceId } = scope;
  const { data: activation, error: activationError } = await selectCurrentFactoryActivation(
    supabase,
    workspaceId,
    factory.id,
  );
  if (activationError) throw activationError;
  if (!activation) return null;
  const { data: stored, error } = await selectStoredFactoryDefinition(
    supabase,
    workspaceId,
    factory.id,
    { kind: "revision", id: activation.revision_id },
  );
  if (error) throw error;
  if (!stored) return null;
  const definition = readVerifiedFactoryDefinition(stored.definition_json, stored.canonical_digest);
  if (!definition) return null;
  return {
    activationNumber: activation.activation_number,
    definitionRevisionId: stored.id,
    grantId: definition.executionGrant?.id ?? null,
    grantVersion: definition.executionGrant?.version ?? null,
    bindingId: definition.credentialBindingId ?? null,
  };
}

function resourcePage<T extends { id: string }>(rows: T[], selected: T | null) {
  const entries = rows.slice(0, pageSize);
  const next = rows.length > pageSize ? (entries.at(-1)?.id ?? null) : null;
  return {
    entries:
      selected && !entries.some(({ id }) => id === selected.id) ? [selected, ...entries] : entries,
    next,
    selected,
  };
}

export async function loadGovernance(
  scope: Scope,
  {
    afterGrant,
    afterPrincipal,
    afterBinding,
    afterToken,
    auditCursor,
    source,
  }: {
    afterGrant?: string;
    afterPrincipal?: string;
    afterBinding?: string;
    afterToken?: string;
    auditCursor?: string;
    source?: FactoryAuditSource;
  },
) {
  const { factory, supabase, workspaceId } = scope;
  const asOf = Date.now();
  const canApprove = factory.status === "active";
  const principalsQuery = () =>
    supabase
      .from("service_principals")
      .select(principalColumns)
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factory.id);
  const grantsQuery = () =>
    supabase
      .from("factory_execution_grants")
      .select(grantColumns)
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factory.id);
  const principalPage = principalsQuery()
    .order("id")
    .limit(pageSize + 1);
  const grantPage = grantsQuery()
    .order("id")
    .limit(pageSize + 1);
  // The main page lists the factory's tokens across grants; a grant view lists only its own.
  const tokenQuery = () =>
    supabase
      .from("factory_machine_tokens")
      .select(
        "id, name, scopes, created_at, expires_at, revoked_at, last_used_at, last_used_scope, execution_grant_id, execution_grant_version",
      )
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factory.id);
  const tokenPage = !canApprove
    ? null
    : source?.kind === "grant"
      ? tokenQuery()
          .eq("execution_grant_id", source.id)
          .order("id")
          .limit(pageSize + 1)
      : !source
        ? tokenQuery()
            .order("id")
            .limit(pageSize + 1)
        : null;
  const showApproval = canApprove && (!source || source.kind === "principal");
  // Every grant that can still issue a machine token, read apart from the grant
  // page so the main page's token form isn't limited to the grants on screen.
  const issuableGrants = async () => {
    const pageLength = 500;
    const rows: NonNullable<Awaited<ReturnType<typeof grantsQuery>>["data"]> = [];
    let after: string | undefined;
    do {
      const query = grantsQuery()
        .is("revoked_at", null)
        .gt("expires_at", new Date(asOf).toISOString())
        .order("id")
        .limit(pageLength);
      const { data, error } = await (after ? query.gt("id", after) : query);
      if (error) throw error;
      rows.push(...data.filter(({ command_scopes }) => command_scopes.length > 0));
      after = data.length === pageLength ? data.at(-1)?.id : undefined;
    } while (after);
    return rows;
  };
  const principalChoices = async () => {
    const pageLength = 500;
    const choices: { id: string; label: string }[] = [];
    let after: string | undefined;
    do {
      const query = principalsQuery().order("id").limit(pageLength);
      const { data, error } = await (after ? query.gt("id", after) : query);
      if (error) throw error;
      for (const { id, name, slug } of data) choices.push({ id, label: `${name} (${slug})` });
      after = data.length === pageLength ? data.at(-1)?.id : undefined;
    } while (after);
    return choices.sort(
      (left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id),
    );
  };
  const currentAuthority = canApprove ? loadCurrentAuthority(scope) : Promise.resolve(null);
  const selectedBindingId = source?.kind === "binding" ? source.id : null;
  const credentialScope = { p_workspace_id: workspaceId, p_factory_id: factory.id };
  const readCredential = (id: string) =>
    supabase.rpc("read_factory_credential_ownership", { ...credentialScope, p_binding_id: id });
  const [
    principals,
    grants,
    selectedPrincipal,
    selectedGrant,
    tokens,
    issuable,
    credentialPage,
    selectedCredential,
    publishedCredential,
    members,
    approvalPrincipals,
    repositories,
    policies,
    currentPolicy,
    tools,
    authority,
    audit,
  ] = await Promise.all([
    canApprove ? (afterPrincipal ? principalPage.gt("id", afterPrincipal) : principalPage) : null,
    canApprove ? (afterGrant ? grantPage.gt("id", afterGrant) : grantPage) : null,
    source?.kind === "principal" ? principalsQuery().eq("id", source.id).maybeSingle() : null,
    source?.kind === "grant" ? grantsQuery().eq("id", source.id).maybeSingle() : null,
    tokenPage && (afterToken ? tokenPage.gt("id", afterToken) : tokenPage),
    canApprove && !source ? issuableGrants() : [],
    !source
      ? supabase.rpc("read_factory_credential_ownership", {
          ...credentialScope,
          ...(afterBinding ? { p_after_id: afterBinding } : {}),
          p_limit: pageSize + 1,
        })
      : null,
    selectedBindingId ? readCredential(selectedBindingId) : null,
    !source
      ? currentAuthority.then((authority) =>
          authority?.bindingId ? readCredential(authority.bindingId) : null,
        )
      : null,
    canApprove
      ? supabase
          .from("workspace_members")
          .select("id, full_name, email, is_active")
          .eq("workspace_id", workspaceId)
          .eq("kind", "human")
          .order("full_name")
          .order("id")
      : null,
    showApproval ? principalChoices() : [],
    canApprove ? loadFactoryDefinitionRepositories(supabase, workspaceId, factory.id) : [],
    showApproval
      ? supabase
          .from("execution_policy_revisions")
          .select("id, revision, requirements")
          .eq("workspace_id", workspaceId)
          .order("revision", { ascending: false })
          .limit(100)
      : null,
    showApproval
      ? supabase
          .from("execution_policies")
          .select("current_revision_id")
          .eq("workspace_id", workspaceId)
          .maybeSingle()
      : null,
    showApproval
      ? readPages((from, to) =>
          supabase
            .from("factory_mcp_server_revisions")
            .select("id, revision_number, operation_names, factory_mcp_servers!inner(name)")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factory.id)
            .is("revoked_at", null)
            .order("created_at", { ascending: false })
            .order("id")
            .range(from, to),
        )
      : [],
    currentAuthority,
    canApprove || source?.kind === "event"
      ? readFactoryAuditPage(supabase, workspaceId, factory.id, {
          cursor: auditCursor,
          facet: "governance",
          source,
          limit: pageSize,
        })
      : { events: [], nextCursor: null },
  ]);
  // On the main page a failed token read leaves the Machine tokens section
  // unavailable and the rest of Access in place; a grant view still fails whole.
  const tokensUnavailable = !source && Boolean(tokens?.error);
  for (const response of [
    principals,
    grants,
    selectedPrincipal,
    selectedGrant,
    tokensUnavailable ? null : tokens,
    credentialPage,
    selectedCredential,
    publishedCredential,
    members,
    policies,
    currentPolicy,
  ]) {
    if (response?.error) throw response.error;
  }

  const selected = selectedCredential?.data?.[0] ?? null;
  const published = publishedCredential?.data?.[0] ?? null;
  const { entries: credentialRows, next: nextBinding } = resourcePage(
    credentialPage?.data ?? [],
    selected,
  );
  if (published && !credentialRows.some(({ id }) => id === published.id)) {
    credentialRows.unshift(published);
  }
  const bindings = credentialRows.map((row) => ({
    id: row.id,
    principalId: row.service_principal_id,
    grantId: row.execution_grant_id,
    agentId: row.factory_agent_id,
    provider: row.agent_provider,
    openCodeProviderId: row.open_code_provider_id,
    status: row.status,
    version: row.version,
    materialRevision: row.material_revision,
    rotatedAt: row.rotated_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }));

  const principalList = resourcePage(principals?.data ?? [], selectedPrincipal?.data ?? null);
  const grantList = resourcePage(grants?.data ?? [], selectedGrant?.data ?? null);
  const grant = grantList.selected;
  const historicalIds = canApprove
    ? []
    : [
        ...audit.events.flatMap((event) => [
          event.actor_member_id,
          auditDetailSchema.safeParse(event.detail).data?.budget_payer_member_id,
        ]),
        grant?.approved_by_member_id,
        grant?.revoked_by_member_id,
        grant?.budget_payer_member_id,
      ].filter((id): id is string => Boolean(id));
  const historicalMembers = historicalIds.length
    ? await supabase
        .from("workspace_members")
        .select("id, full_name, email, is_active")
        .eq("workspace_id", workspaceId)
        .eq("kind", "human")
        .in("id", [...new Set(historicalIds)])
    : null;
  const tokenList = resourcePage((!tokensUnavailable && tokens?.data) || [], null);
  const evidence = await loadGovernanceEvidence(scope, {
    asOf,
    bindings,
    tokenGrantIds: source
      ? []
      : [
          ...tokenList.entries.map((token) => token.execution_grant_id),
          ...issuable.map(({ id }) => id),
        ],
    events: audit.events,
    source,
    visibleGrants: source ? (grantList.selected ? [grantList.selected] : []) : grantList.entries,
  });
  return {
    audit,
    asOf,
    authority,
    evidence,
    bindings,
    nextBinding,
    selectedBindingId: selected?.id ?? null,
    canApprove,
    grantList,
    tokenList,
    tokensUnavailable,
    issuableGrants: issuable,
    principalList,
    principalOptions: approvalPrincipals,
    memberOptions: (members?.data ?? historicalMembers?.data ?? []).map((row) => ({
      id: row.id,
      label: row.full_name?.trim() || row.email || "Workspace member (name unavailable)",
      choiceLabel:
        [row.full_name?.trim(), row.email].filter(Boolean).join(" · ") ||
        "Workspace member (name unavailable)",
      active: row.is_active,
    })),
    repositoryOptions: repositories.map(({ id, full_name }) => ({ id, label: full_name })),
    policyOptions: (policies?.data ?? []).map((row) =>
      governancePolicy(row, currentPolicy?.data?.current_revision_id),
    ),
    toolOptions: tools.flatMap((row) =>
      row.operation_names.map((operation) => ({
        id: mcpOperationScopeId(row.id, operation),
        label: `${row.factory_mcp_servers.name} · v${row.revision_number} · ${operation}`,
      })),
    ),
  };
}

export type GovernanceData = Awaited<ReturnType<typeof loadGovernance>>;
export type GovernanceScope = Scope;
