"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import { ConnectionEvidence } from "@/features/settings/connection-evidence";
import {
  connectorInventorySchema,
  type ConnectorInventory,
} from "@/lib/connectors/diagnostics-contracts";
import { workspacePersonalSlackPath } from "@/lib/routes";

import { CatalogStatus, ResourceIdDetails, useConnectorCatalog } from "./catalog";
import { readConnectorResponse } from "./request";
import { SlackConnectorAccess, slackWorkspaceOption, useSlackConnectorSetup } from "./slack-access";

function ConnectorControlsLoading() {
  return (
    <p className="text-sm text-muted" role="status">
      Loading connector settings…
    </p>
  );
}

const ConnectorSetup = dynamic(() => import("./setup").then((module) => module.ConnectorSetup), {
  loading: ConnectorControlsLoading,
  ssr: false,
});
const GitHubRequestRule = dynamic(
  () => import("./setup").then((module) => module.GitHubRequestRule),
  {
    loading: ConnectorControlsLoading,
    ssr: false,
  },
);
const LinearConnectorPolicies = dynamic(
  () => import("./linear-policies").then((module) => module.LinearConnectorPolicies),
  { loading: ConnectorControlsLoading, ssr: false },
);
const ConnectorDeliveryHistory = dynamic(
  () => import("./history").then((module) => module.ConnectorDeliveryHistory),
  { loading: ConnectorControlsLoading, ssr: false },
);

export type ConnectorInstallation = ConnectorInventory["installations"][number];
export type ConnectorResource = ConnectorInventory["resources"][number];
export type ConnectorProvider = ConnectorResource["provider"];

const providerLabel = { github: "GitHub", linear: "Linear", slack: "Slack" };
const providerOptions = Object.entries(providerLabel).map(([value, label]) => ({ label, value }));
const kindLabel = {
  repository: "Repository",
  team: "Team",
  project: "Project",
  channel: "Channel",
};

const mappedLabel: Record<ConnectorProvider, string> = {
  github: "Mapped repository",
  linear: "Mapped Linear resource",
  slack: "Mapped channel",
};

const unmappedLabel: Record<ConnectorProvider, string> = {
  github: "No repository mapped yet",
  linear: "No Linear team or project mapped yet",
  slack: "No channel mapped yet",
};

const mappingPurpose: Record<ConnectorProvider, (factory: string) => string> = {
  github: (factory) =>
    `Map a GitHub repository to start sessions in ${factory} from labelled issues and pull requests.`,
  linear: (factory) =>
    `Map a Linear team or project to start sessions in ${factory} from its issues and post updates back.`,
  slack: (factory) => `Map a Slack channel to start sessions in ${factory} from its threads.`,
};

export const connectionStatusLabel: Record<ConnectorResource["connectionStatus"], string> = {
  connected: "Connected",
  disconnected: "Disconnected",
  credential_unavailable: "Access unavailable",
};

export function resourceLabel(resource: ConnectorResource) {
  return (
    resource.label?.trim() ||
    `Unnamed ${providerLabel[resource.provider]} ${kindLabel[resource.kind].toLowerCase()} mapping`
  );
}

/** A factory manager's connector mappings. Other members see the page's read-only note instead. */
export function ConnectorResources({
  archived = false,
  factoryId,
  factoryName,
  workspaceId,
  workspaceSlug,
}: {
  archived?: boolean;
  factoryId: string;
  factoryName?: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const search = useSearchParams();
  const [selectedProvider, setProvider] = useState<ConnectorProvider>();
  const fromSlack = search.get("connector") === "slack";
  const provider = selectedProvider ?? (fromSlack ? "slack" : "github");
  // The return message describes the connection as it was on arrival.
  const [arrived, setArrived] = useState(true);
  const slackResult = fromSlack && arrived ? search.get("slackResult") : null;
  const [inventory, setInventory] = useState<ConnectorInventory | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const factoryEndpoint = `/api/workspaces/${workspaceId}/factories/${factoryId}`;
  const endpoint = `${factoryEndpoint}/connectors`;

  useEffect(() => {
    const abort = new AbortController();
    void fetch(endpoint, { signal: abort.signal })
      .then((response) => readConnectorResponse(response, connectorInventorySchema))
      .then((data) => {
        if (abort.signal.aborted) return;
        setInventory(data);
        setError(false);
      })
      .catch(() => {
        if (abort.signal.aborted) return;
        setInventory(null);
        setError(true);
      })
      .finally(() => {
        if (!abort.signal.aborted) setRefreshing(false);
      });
    return () => abort.abort();
  }, [endpoint, reload]);

  function refresh() {
    setRefreshing(true);
    setError(false);
    setReload((value) => value + 1);
  }

  return (
    <div className="ui-sheet grid min-w-0 items-start gap-x-3 gap-y-4 p-4 sm:p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)]">
      <SelectField
        disabled={!inventory}
        label="Provider"
        onValueChange={(next) => {
          if (next === provider) return;
          setArrived(false);
          if (next === "github" || next === "linear" || next === "slack") setProvider(next);
        }}
        options={providerOptions}
        value={provider}
      />
      {error ? (
        <div className="col-span-full flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-danger" role="alert">
            Couldn’t load connector resources.
          </p>
          <Button className="ui-button-primary" onClick={refresh} type="button">
            Reload resources
          </Button>
        </div>
      ) : inventory ? (
        <ProviderResources
          archived={archived}
          factoryEndpoint={factoryEndpoint}
          factoryName={factoryName}
          inventory={inventory}
          key={provider}
          onChanged={() => {
            setArrived(false);
            refresh();
          }}
          provider={provider}
          refreshing={refreshing}
          slackResult={slackResult}
          workspaceSlug={workspaceSlug}
        />
      ) : (
        <p className="text-sm text-muted" role="status">
          Loading connector resources…
        </p>
      )}
    </div>
  );
}

function ProviderResources({
  archived,
  factoryEndpoint,
  factoryName,
  inventory,
  onChanged,
  provider,
  refreshing,
  slackResult,
  workspaceSlug,
}: {
  archived: boolean;
  factoryEndpoint: string;
  factoryName?: string;
  inventory: ConnectorInventory;
  onChanged: () => void;
  provider: ConnectorProvider;
  refreshing: boolean;
  slackResult: string | null;
  workspaceSlug: string;
}) {
  const [selected, setSelected] = useState("");
  const [knownNames, setKnownNames] = useState<Record<string, string>>({});
  const [selectedInstallation, setSelectedInstallation] = useState("");
  const [policyRevision, setPolicyRevision] = useState(0);
  const endpoint = `${factoryEndpoint}/connectors`;
  const providerResources = inventory.resources.filter(
    (resource) => resource.provider === provider,
  );
  const installations = inventory.installations.filter(
    (installation) => installation.provider === provider,
  );
  const slackSetup = useSlackConnectorSetup(
    provider === "slack" && !refreshing ? endpoint : null,
    installations
      .map(({ id, status, generation }) => `${id}:${status}:${generation}`)
      .sort()
      .join(","),
  );
  const selectedResource =
    providerResources.find(({ id }) => id === selected) ?? providerResources[0];
  const installation =
    installations.find(({ id }) => id === selectedInstallation) ??
    installations.find(({ id }) => id === selectedResource?.installationId) ??
    installations.find(({ status }) => status === "connected") ??
    (provider === "slack" || installations.length === 1 ? installations[0] : undefined);
  const resources =
    provider === "slack" && installation
      ? providerResources.filter(({ installationId }) => installationId === installation.id)
      : providerResources;
  const resource = resources.find(({ id }) => id === selected) ?? resources[0];
  const status = resource?.connectionStatus ?? installation?.status;
  const canUseProvider = resource?.enabled === true && status === "connected";
  const verified = useConnectorCatalog(
    endpoint,
    inventory.canConfigure &&
      resource &&
      !resource.label &&
      status === "connected" &&
      provider !== "github"
      ? new URLSearchParams({ provider, kind: "resource", resourceId: resource.id }).toString()
      : null,
  );
  const verifiedName = verified.catalog?.resources.find(
    (item) => item.id === resource?.externalId,
  )?.label;
  const verifiedContext = verified.catalog?.tenant.label;
  const selectedSlackWorkspace = slackSetup.setup?.installations.find(
    (entry) => entry.id === installation?.id,
  );
  const slackTeamName = selectedSlackWorkspace?.teamName.trim();

  function rememberResourceName() {
    if (!resource || !verifiedName) return;
    setKnownNames((current) => ({ ...current, [resource.id]: verifiedName }));
  }

  return (
    <>
      <div className="min-w-0 space-y-2">
        {provider === "slack" && installations.length > 1 ? (
          <SelectField
            className="max-w-xs"
            fallbackLabel="Choose a workspace"
            label="Slack workspace"
            onValueChange={(installationId) => {
              if (installationId === installation?.id) return;
              rememberResourceName();
              setSelectedInstallation(installationId);
            }}
            options={installations.map((item) => {
              const workspace = slackSetup.setup?.installations.find(
                (entry) => entry.id === item.id,
              );
              return {
                label: workspace
                  ? slackWorkspaceOption(workspace)
                  : `${slackSetup.setup || slackSetup.loadFailed ? "Workspace name unavailable" : "Loading Slack workspace…"} · ${connectionStatusLabel[item.status]}`,
                value: item.id,
              };
            })}
            value={installation?.id ?? ""}
            wrap
          />
        ) : null}
        {resource ? (
          <SelectField
            label={mappedLabel[provider]}
            onValueChange={(resourceId) => {
              if (resourceId === resource.id) return;
              rememberResourceName();
              setSelected(resourceId);
            }}
            options={resources.map((item) => {
              const name =
                (item.id === resource.id ? verifiedName : undefined) ??
                knownNames[item.id] ??
                resourceLabel(item);
              return { label: item.enabled ? name : `${name} (disabled)`, value: item.id };
            })}
            value={resource.id}
            wrap
          />
        ) : (
          <UnmappedResource
            label={mappedLabel[provider]}
            placeholder={unmappedLabel[provider]}
            purpose={mappingPurpose[provider](factoryName ?? "this factory")}
          />
        )}
        {resource ? (
          <>
            {verifiedName || knownNames[resource.id] || resource.label ? (
              <p className="text-xs text-muted">
                {providerLabel[provider]} {kindLabel[resource.kind].toLowerCase()}
                {verifiedContext && verifiedContext !== installation?.externalTenantId
                  ? ` · ${verifiedContext}`
                  : ""}
              </p>
            ) : null}
            {!resource.label && !verifiedName && !knownNames[resource.id] && !verified.loading ? (
              <p className="text-xs text-muted">
                {inventory.canConfigure
                  ? "To identify or replace this mapping, find the resource by name below. The current mapping won’t change automatically."
                  : "A workspace admin can find this resource by name in connector setup."}
              </p>
            ) : null}
            <ResourceIdDetails ids={[resource.externalId]} label="Provider resource ID" />
            <CatalogStatus catalog={verified} label="mapped resource name" />
          </>
        ) : null}
        {status ? (
          <div className="flex flex-wrap items-center gap-2">
            <ConnectionEvidence
              label={connectionStatusLabel[status]}
              state={
                status === "connected"
                  ? "linked"
                  : status === "credential_unavailable"
                    ? "unavailable"
                    : "neutral"
              }
            />
            {resource && !resource.enabled ? (
              <ConnectionEvidence label="Mapping disabled" state="neutral" />
            ) : null}
          </div>
        ) : null}
        {!inventory.canConfigure ? (
          <p className="text-sm text-muted">
            {archived
              ? "Connector setup is read-only for archived factories."
              : "Workspace admins can change connector setup."}
          </p>
        ) : null}
      </div>
      <div className="col-span-full min-w-0 space-y-5 border-t border-border pt-4 [&>*+*]:border-t [&>*+*]:border-border [&>*+*]:pt-4">
        {resource ? (
          <ConnectorDeliveryHistory
            endpoint={`${endpoint}/${resource.id}`}
            key={`${resource.id}:${resource.mappingRevision}:${status}:${policyRevision}`}
            workspaceSlug={workspaceSlug}
          />
        ) : null}
        {provider === "slack" ? (
          <SlackConnectorAccess
            endpoint={endpoint}
            installationId={installation?.id}
            key={`${installation?.id}:${installation?.generation}:${installation?.status}`}
            personalHref={workspacePersonalSlackPath(workspaceSlug)}
            result={slackResult}
            setupState={slackSetup}
          />
        ) : null}
        {inventory.canConfigure ? (
          <ConnectorSetup
            disabled={refreshing}
            endpoint={endpoint}
            factoryName={factoryName}
            installation={installation}
            installations={installations}
            installationName={
              slackTeamName !== selectedSlackWorkspace?.teamId ? slackTeamName : undefined
            }
            onChanged={(resourceId) => {
              if (resourceId) setSelected(resourceId);
              onChanged();
            }}
            onSelectMapped={(resourceId, name) => {
              setKnownNames((current) => ({ ...current, [resourceId]: name }));
              setSelected(resourceId);
            }}
            provider={provider}
            resource={resource}
            resourceName={resource ? (verifiedName ?? knownNames[resource.id]) : undefined}
            resources={resources}
            workspaceSlug={workspaceSlug}
          />
        ) : null}
        {inventory.canConfigure &&
        resource?.provider === "github" &&
        (canUseProvider || resource.githubRequests.some((rule) => rule.enabled)) ? (
          <GitHubRequestRule
            canManageLabels={canUseProvider}
            disabled={refreshing}
            endpoint={endpoint}
            key={resource.id}
            onChanged={onChanged}
            resource={resource}
          />
        ) : null}
        {inventory.canConfigure && resource?.provider === "linear" && canUseProvider ? (
          <LinearConnectorPolicies
            factoryEndpoint={factoryEndpoint}
            onChanged={() => setPolicyRevision((value) => value + 1)}
            key={`${resource.id}:${resource.mappingRevision}`}
            resource={resource}
          />
        ) : null}
      </div>
    </>
  );
}

/** Empty state shaped like the mapped-resource field so it lines up beside the provider picker. */
function UnmappedResource({
  label,
  placeholder,
  purpose,
}: {
  label: string;
  placeholder: string;
  purpose: string;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="text-[13px] font-medium text-foreground">{label}</p>
      <p className="flex min-h-10 items-center rounded-content border border-dashed border-border-control px-3 py-2.5 text-sm text-muted">
        {placeholder}
      </p>
      <p className="text-xs text-muted">{purpose}</p>
    </div>
  );
}
