"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { SelectField } from "@/components/ui/select";
import {
  ConnectionEvidence,
  ConnectionReceipt,
  quietConnectionAction,
} from "@/features/settings/connection-evidence";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  connectorCatalogResponseSchema,
  connectorSetupCommandSchema,
  connectorSetupErrorCodes,
  connectorSetupResponseSchema,
  type ConnectorCatalogResponse,
  type ConnectorSetupCommand,
  type ConnectorSetupResponse,
} from "@/lib/connectors/setup-contracts";
import { workspaceIntegrationsPath } from "@/lib/routes";

import { CatalogStatus, providerLabel, ResourceIdDetails, useConnectorCatalog } from "./catalog";
import { connectorCommand } from "./request";
import type { ConnectorInstallation, ConnectorProvider, ConnectorResource } from "./resources";

type ResourceKind = ConnectorResource["kind"];
type MappingConfirmation = Extract<
  ConnectorSetupCommand,
  { action: "disconnect" | "disable" | "release" }
>;
type IntakeConfirmation = Extract<ConnectorSetupCommand, { action: "disable_github_request" }>;

const setupMessage: Record<ConnectorSetupCommand["action"], string> = {
  connect: "Connector connected.",
  map: "Resource mapped to this factory.",
  disable: "Resource mapping disabled.",
  release: "Resource released. Another factory or workspace can map it now.",
  disconnect: "Connector disconnected.",
  github_request: "GitHub request label saved.",
  disable_github_request: "Requests stopped. They stay off until you save a request label.",
};

const connectScope: Record<ConnectorProvider, string> = {
  github: "repositories",
  linear: "teams and projects",
  slack: "channels",
};

const connectedSetupCopy: Record<Exclude<ConnectorProvider, "slack">, string> = {
  github: "Choose a repository to map to",
  linear: "Choose a team or project to map to",
};

const confirmationCopy: Record<
  MappingConfirmation["action"],
  { action: string; pending: string; receipt: string; effect: string }
> = {
  disable: {
    action: "Disable mapping",
    pending: "Disabling mapping…",
    receipt: "Selected factory mapping",
    effect:
      "New work and replies through this mapping will stop. Delivery history stays available.",
  },
  release: {
    action: "Release resource",
    pending: "Releasing resource…",
    receipt: "Selected factory mapping",
    effect:
      "This factory gives up the resource, so another factory or workspace can map it. Delivery history stays with this factory. To use the resource here again, map it again.",
  },
  disconnect: {
    action: "Disconnect connector",
    pending: "Disconnecting…",
    receipt: "Shared workspace installation",
    effect:
      "Every factory in this workspace that uses this installation loses the connection. Delivery history stays available.",
  },
};

const setupAction: Record<ConnectorSetupCommand["action"], string> = {
  connect: "connect the provider",
  map: "map the resource",
  disable: "disable the mapping",
  release: "release the resource",
  disconnect: "disconnect the connector",
  github_request: "save the request label",
  disable_github_request: "turn off new sessions from these requests",
};

function useConnectorSetup(
  endpoint: string,
  setMessage: (message: FlashMessage) => void,
  onChanged: (resourceId?: string) => void,
) {
  return useApiAction<ConnectorSetupResponse, [ConnectorSetupCommand], true>({
    call: (command) => fetch(`${endpoint}/setup`, connectorCommand(command)),
    errorText: (_error, [command]) =>
      `Couldn’t ${setupAction[command.action]}. Reload resources and try again.`,
    safeError: {
      messages: connectorSetupErrorCodes,
      unconfirmed: "Couldn’t confirm the change. Reload connector resources before trying again.",
    },
    onSuccess: (payload, [command]) => {
      const result = connectorSetupResponseSchema.parse(payload);
      onChanged(command.action === "map" && "resourceId" in result ? result.resourceId : undefined);
      return true;
    },
    setFlashMessage: setMessage,
    successText: (_payload, [command]) => setupMessage[command.action],
  });
}

function useCatalog(endpoint: string, query: string, setMessage: (message: FlashMessage) => void) {
  const [catalog, setCatalog] = useState<ConnectorCatalogResponse | null>(null);
  const [selected, setSelected] = useState("");
  const action = useApiAction<ConnectorCatalogResponse, [string?]>({
    call: (cursor) => {
      const search = new URLSearchParams(query);
      if (cursor) search.set("cursor", cursor);
      return fetch(`${endpoint}/catalog?${search}`);
    },
    errorText: "Couldn’t check resource access. Check the connection and try again.",
    safeError: {},
    onSuccess: (payload, [cursor]) => {
      const data = connectorCatalogResponseSchema.parse(payload);
      setCatalog((prior) => {
        if (!prior || !cursor || prior.tenant.id !== data.tenant.id) return data;
        const known = new Set(prior.resources.map(({ id }) => id));
        return {
          ...data,
          resources: [...prior.resources, ...data.resources.filter(({ id }) => !known.has(id))],
        };
      });
      if (!cursor) setSelected("");
    },
    setFlashMessage: setMessage,
  });

  return {
    catalog,
    setSelected,
    option: catalog?.resources.find(({ id }) => id === selected),
    load: action.run,
    busy: action.isBusy,
  };
}

function CatalogChoices({
  busy,
  catalog,
  disabled,
  label,
  loadOlder,
  onSelect,
  selected,
}: {
  busy: boolean;
  catalog: ConnectorCatalogResponse;
  disabled: boolean;
  label: string;
  loadOlder: (cursor: string) => void;
  onSelect: (id: string) => void;
  selected: string;
}) {
  return (
    <div className="space-y-2">
      {catalog.resources.length ? (
        <SelectField
          className="max-w-xl"
          disabled={disabled}
          emptyOption={{ label: "Choose an option", value: "" }}
          label={label}
          onValueChange={onSelect}
          options={catalog.resources.map(({ id, label, description }) => ({
            label: description ? `${label} · ${description}` : label,
            value: id,
          }))}
          value={selected}
          wrap
        />
      ) : (
        <p className="text-sm text-muted">No available options were returned.</p>
      )}
      {catalog.nextCursor ? (
        <Button
          className="ui-button"
          disabled={disabled || busy}
          onClick={() => {
            if (catalog.nextCursor) loadOlder(catalog.nextCursor);
          }}
          type="button"
        >
          {busy ? "Loading…" : "Load more options"}
        </Button>
      ) : null}
    </div>
  );
}

export function ConnectorSetup({
  disabled,
  endpoint,
  factoryName,
  installation,
  installationName,
  installations,
  onChanged,
  onSelectMapped,
  provider,
  resource,
  resourceName,
  resources,
  workspaceSlug,
}: {
  disabled: boolean;
  endpoint: string;
  factoryName?: string;
  installation?: ConnectorInstallation;
  installationName?: string;
  installations: ConnectorInstallation[];
  onChanged: (resourceId?: string) => void;
  onSelectMapped?: (resourceId: string, name: string) => void;
  provider: ConnectorProvider;
  resource?: ConnectorResource;
  resourceName?: string;
  resources: ConnectorResource[];
  workspaceSlug: string;
}) {
  const [linearKind, setLinearKind] = useState<"team" | "project">("team");
  const kind = provider === "github" ? "repository" : provider === "slack" ? "channel" : linearKind;
  const connected =
    provider === "slack"
      ? installation?.status === "connected"
      : installations.some(({ status }) => status === "connected");
  const [confirm, setConfirm] = useState<{
    command: MappingConfirmation;
    detail?: string;
    subject: string;
    title: string;
  } | null>(null);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const setupHeadingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusRef = useRef<HTMLElement>(null);
  const action = useConnectorSetup(endpoint, setMessage, onChanged);
  const inactive = disabled || action.isBusy;
  const copy = confirmationCopy[confirm?.command.action ?? "disable"];
  const releasable = Boolean(
    resource && installation && (!resource.enabled || installation.status === "disconnected"),
  );

  function openConfirmation(command: MappingConfirmation, opener: HTMLButtonElement) {
    restoreFocusRef.current = opener;
    setMessage(null);
    if (command.action === "disconnect" && installation) {
      const label = providerLabel[provider];
      setConfirm({
        command,
        detail:
          provider === "github"
            ? `Installation ${installation.externalInstallationId}`
            : `${provider === "slack" ? "Workspace" : "Organization"} ${installation.externalTenantId}`,
        subject: installationName ?? label,
        title: `Disconnect ${label} from this workspace?`,
      });
    } else if ((command.action === "disable" || command.action === "release") && resource) {
      const name = resourceName || resource.label?.trim();
      const subject = name || "this resource";
      setConfirm({
        command,
        detail: name ? undefined : `Provider resource ${resource.externalId}`,
        subject: factoryName ? `${factoryName} · ${subject}` : subject,
        title:
          command.action === "release"
            ? `Release ${subject} from this factory?`
            : `Disable mapping for ${subject}?`,
      });
    }
  }

  async function confirmChange() {
    if (!confirm) return;
    setMessage(null);
    if (await action.run(confirm.command)) {
      restoreFocusRef.current = setupHeadingRef.current;
      setConfirm(null);
    }
  }

  return (
    <div className="space-y-3">
      <h3 className={settingsSubheadingClass} ref={setupHeadingRef} tabIndex={-1}>
        Connector setup
      </h3>
      <p className="type-secondary max-w-[64ch] text-muted">
        {provider !== "slack" && connected ? (
          `${connectedSetupCopy[provider]} ${factoryName ?? "this factory"}.`
        ) : provider === "github" ? (
          <>
            Set up the{" "}
            <Link
              className="font-medium text-accent hover:underline"
              href={workspaceIntegrationsPath(workspaceSlug, "github")}
              prefetch={false}
            >
              GitHub App
            </Link>{" "}
            to find repositories assigned to this factory.
          </>
        ) : provider === "linear" &&
          installations.some(({ status }) => status === "credential_unavailable") ? (
          <>
            The Linear API key changed or was removed. Check Linear access, then reconnect it. If no
            key is saved, save one in{" "}
            <Link
              className="font-medium text-accent hover:underline"
              href={workspaceIntegrationsPath(workspaceSlug, "linear")}
              prefetch={false}
            >
              Linear settings
            </Link>{" "}
            first.
          </>
        ) : provider === "linear" && installation ? (
          "Check Linear access, then reconnect it to map teams and projects."
        ) : provider === "linear" ? (
          <>
            Save a key in{" "}
            <Link
              className="font-medium text-accent hover:underline"
              href={workspaceIntegrationsPath(workspaceSlug, "linear")}
              prefetch={false}
            >
              Linear settings
            </Link>{" "}
            to find teams and projects.
          </>
        ) : (
          "Invite the Wallie app to a Slack channel before mapping it to this factory."
        )}
      </p>
      {provider === "linear" && !resource ? (
        <p className="type-secondary max-w-[64ch] text-muted">
          After mapping, choose which issue statuses start sessions and whether Wallie updates
          Linear.
        </p>
      ) : null}
      {provider === "linear" && connected ? (
        <SelectField
          className="max-w-xs"
          disabled={inactive}
          label="Resource type"
          onValueChange={(value) => setLinearKind(value === "project" ? "project" : "team")}
          options={[
            { label: "Team", value: "team" },
            { label: "Project", value: "project" },
          ]}
          value={linearKind}
        />
      ) : null}
      {provider !== "slack" || installation?.status === "connected" ? (
        <MapResource
          disabled={inactive}
          endpoint={endpoint}
          installation={provider === "slack" ? installation : undefined}
          installations={installations}
          key={
            provider === "slack" ? `${kind}:${installation?.id}:${installation?.generation}` : kind
          }
          connected={connected}
          kind={kind}
          onSelectMapped={onSelectMapped}
          provider={provider}
          resources={resources}
          run={action.run}
          setMessage={setMessage}
        />
      ) : null}
      {installation &&
      (resource?.enabled || releasable || installation.status !== "disconnected") ? (
        <div className="flex flex-wrap gap-2">
          {resource?.enabled ? (
            <button
              className={quietConnectionAction}
              disabled={inactive}
              onClick={(event) =>
                openConfirmation(
                  {
                    action: "disable",
                    resourceId: resource.id,
                    expectedGeneration: installation.generation,
                    expectedMappingRevision: resource.mappingRevision,
                  },
                  event.currentTarget,
                )
              }
              type="button"
            >
              Disable mapping
            </button>
          ) : null}
          {resource && releasable ? (
            <button
              className={quietConnectionAction}
              disabled={inactive}
              onClick={(event) =>
                openConfirmation(
                  {
                    action: "release",
                    resourceId: resource.id,
                    expectedGeneration: installation.generation,
                    expectedMappingRevision: resource.mappingRevision,
                  },
                  event.currentTarget,
                )
              }
              type="button"
            >
              Release resource
            </button>
          ) : null}
          {installation.status !== "disconnected" ? (
            <button
              className={quietConnectionAction}
              disabled={inactive}
              onClick={(event) =>
                openConfirmation(
                  {
                    action: "disconnect",
                    installationId: installation.id,
                    expectedGeneration: installation.generation,
                  },
                  event.currentTarget,
                )
              }
              type="button"
            >
              Disconnect connector
            </button>
          ) : null}
        </div>
      ) : null}
      <DestructiveConfirmationDialog
        actionLabel={copy.action}
        description={
          <>
            <ConnectionReceipt>
              <span className="type-secondary block text-muted">{copy.receipt}</span>
              <strong className="block font-semibold text-foreground">{confirm?.subject}</strong>
              {confirm?.detail ? (
                <span className="type-secondary block text-muted">{confirm.detail}</span>
              ) : null}
            </ConnectionReceipt>
            {copy.effect}
          </>
        }
        errorMessage={message?.kind === "error" ? message.text : null}
        onConfirm={() => void confirmChange()}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        open={confirm !== null}
        pending={action.isBusy}
        pendingLabel={copy.pending}
        restoreFocusRef={restoreFocusRef}
        title={<span className="[overflow-wrap:anywhere]">{confirm?.title}</span>}
      />
      {confirm === null ? <InlineActionMessage message={message} /> : null}
    </div>
  );
}

function MapResource({
  connected,
  disabled,
  endpoint,
  installation,
  installations,
  kind,
  onSelectMapped,
  provider,
  resources,
  run,
  setMessage,
}: {
  connected: boolean;
  disabled: boolean;
  endpoint: string;
  installation?: ConnectorInstallation;
  installations: ConnectorInstallation[];
  kind: ResourceKind;
  onSelectMapped?: (resourceId: string, name: string) => void;
  provider: ConnectorProvider;
  resources: ConnectorResource[];
  run: (command: ConnectorSetupCommand) => Promise<true | undefined>;
  setMessage: (message: FlashMessage | null) => void;
}) {
  const query = new URLSearchParams({ provider, kind });
  if (installation) query.set("installationId", installation.id);
  const { catalog, setSelected, option, load, busy } = useCatalog(
    endpoint,
    query.toString(),
    setMessage,
  );
  const authority = (installation ? [installation] : installations).find(
    ({ externalTenantId }) => externalTenantId === catalog?.tenant.id,
  );
  const mapping =
    option &&
    resources.find(
      (item) =>
        item.kind === kind &&
        item.externalId === (option.externalId ?? option.id) &&
        item.installationId === authority?.id,
    );

  function getOptions(cursor?: string) {
    setMessage(null);
    void load(cursor);
  }

  function connect() {
    if (!catalog || provider === "slack") return;
    setMessage(null);
    void run({
      action: "connect",
      provider,
      expectedGeneration: authority?.generation ?? 0,
      expectedTenantId: catalog.tenant.id,
    });
  }

  function map() {
    if (!option || !authority) return;
    if (mapping?.enabled) {
      onSelectMapped?.(mapping.id, option.label);
      return;
    }
    const command = connectorSetupCommandSchema.safeParse({
      action: "map",
      installationId: authority.id,
      expectedGeneration: authority.generation,
      expectedMappingRevision: mapping?.mappingRevision ?? 0,
      resource: { kind, id: option.id },
    });
    if (!command.success) {
      setMessage({ kind: "error", text: "Could not verify that resource. Reload your options." });
      return;
    }
    setMessage(null);
    void run(command.data);
  }

  return (
    <div className="space-y-3">
      <Button
        className={catalog ? "ui-button" : "ui-button-primary"}
        disabled={disabled || busy}
        onClick={() => getOptions()}
        type="button"
      >
        {busy && !catalog
          ? "Checking access…"
          : provider === "slack"
            ? "Find Slack channels"
            : !connected
              ? `Check ${providerLabel[provider]} access`
              : provider === "github"
                ? "Find repositories"
                : kind === "project"
                  ? "Find projects"
                  : "Find teams"}
      </Button>
      {catalog ? (
        <div className="ui-sheet space-y-3 p-3">
          <div>
            <ConnectionEvidence
              label={`Access confirmed for ${catalog.tenant.label}`}
              state="checked"
            />
          </div>
          {authority?.status !== "connected" && provider === "slack" ? (
            <p className="text-sm text-muted">
              Slack workspace access changed. Reload its channels.
            </p>
          ) : authority?.status !== "connected" ? (
            <div className="flex flex-col items-start gap-2">
              <p className="type-secondary max-w-[64ch] text-muted">
                {authority
                  ? `Reconnecting restores ${catalog.tenant.label} for every factory in this workspace.`
                  : `Connecting adds ${catalog.tenant.label} to this workspace. Every factory can then map its ${connectScope[provider]}.`}
              </p>
              <Button
                className="ui-button-primary"
                disabled={disabled || busy}
                onClick={connect}
                type="button"
              >
                {authority ? "Reconnect" : "Connect"} {providerLabel[provider]}
              </Button>
            </div>
          ) : (
            <>
              <CatalogChoices
                busy={busy}
                catalog={catalog}
                disabled={disabled}
                label={provider === "slack" ? "Slack channel to map" : "Resource to map"}
                loadOlder={getOptions}
                onSelect={setSelected}
                selected={option?.id ?? ""}
              />
              <Button
                className="ui-button-primary"
                disabled={
                  disabled || busy || !option || Boolean(mapping?.enabled && !onSelectMapped)
                }
                onClick={map}
                type="button"
              >
                {mapping?.enabled
                  ? onSelectMapped
                    ? "View mapped resource"
                    : "Already mapped"
                  : mapping
                    ? "Enable mapping"
                    : "Map to factory"}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function GitHubRequestRule({
  canManageLabels,
  disabled,
  endpoint,
  onChanged,
  resource,
}: {
  canManageLabels: boolean;
  disabled: boolean;
  endpoint: string;
  onChanged: () => void;
  resource: ConnectorResource;
}) {
  const [sourceKind, setSourceKind] = useState<"issue" | "pull_request">("issue");
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<IntakeConfirmation | null>(null);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const ruleHeadingRef = useRef<HTMLHeadingElement>(null);
  const restoreFocusRef = useRef<HTMLElement>(null);
  const action = useConnectorSetup(endpoint, setMessage, onChanged);
  const current = resource.githubRequests.find((rule) => rule.sourceKind === sourceKind);
  const currentId = current ? String(current.labelId) : "";
  const labels = useConnectorCatalog(
    endpoint,
    canManageLabels && (editing || resource.githubRequests.some((rule) => rule.enabled))
      ? new URLSearchParams({
          provider: "github",
          kind: "label",
          resourceId: resource.id,
        }).toString()
      : null,
    resource.githubRequests
      .filter((rule) => rule.enabled)
      .map((rule) => rule.labelId)
      .join(","),
  );
  const { catalog } = labels;
  const savedLabel = catalog?.resources.find((item) => item.id === currentId);
  const selectedId = selected ?? currentId;
  const option = catalog?.resources.find((item) => item.id === selectedId);
  const inactive = disabled || action.isBusy;
  const sourceLabel = sourceKind === "issue" ? "issue" : "pull request";
  const savedLabelStatus = labels.loading
    ? "Looking up the saved label…"
    : labels.loadFailed || !canManageLabels
      ? "Could not verify the saved label."
      : catalog?.nextCursor
        ? "Saved label hasn’t loaded yet. Load more repository labels."
        : "Label unavailable — choose a replacement.";

  async function disableIntake() {
    if (!confirm) return;
    setMessage(null);
    if (await action.run(confirm)) {
      restoreFocusRef.current = ruleHeadingRef.current;
      setConfirm(null);
    }
  }

  return (
    <div className="space-y-3">
      <h3 className={settingsSubheadingClass} ref={ruleHeadingRef} tabIndex={-1}>
        GitHub requests
      </h3>
      <SelectField
        className="max-w-xs"
        disabled={inactive}
        label="Request source"
        onValueChange={(value) => {
          const nextSource = value === "pull_request" ? "pull_request" : "issue";
          if (nextSource === sourceKind) return;
          setSourceKind(nextSource);
          setSelected(null);
          setMessage(null);
        }}
        options={[
          { label: "Issue", value: "issue" },
          { label: "Pull request", value: "pull_request" },
        ]}
        value={sourceKind}
      />
      <p className="text-sm text-muted">
        {current?.enabled ? (
          savedLabel ? (
            <>
              New sessions use{" "}
              <strong className="font-medium text-foreground">{savedLabel.label}</strong> for{" "}
              {sourceLabel} requests{resource.label ? ` in ${resource.label}` : ""}.
            </>
          ) : (
            savedLabelStatus
          )
        ) : (
          "New sessions are off for this request type."
        )}
      </p>
      {current && !current.enabled ? (
        <p className="text-sm text-muted">
          Requests turn off when you stop them, when the resource mapping is disabled, or when the
          factory release or execution grant changes. Save a request label to turn them on. Enabling
          the mapping or going back to an earlier release can also turn them on, unless you stop
          them.
        </p>
      ) : null}
      {current?.enabled && !savedLabel ? (
        <ResourceIdDetails ids={[currentId]} label="Saved label ID" />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canManageLabels && !editing ? (
          <Button
            className="ui-button"
            disabled={inactive}
            onClick={() => {
              setMessage(null);
              setEditing(true);
            }}
            type="button"
          >
            {current ? "Edit request label" : "Find repository labels"}
          </Button>
        ) : null}
        {/* A rule reported off can still be stored on, and a rollback would resume it. */}
        {current ? (
          <Button
            className="ui-button"
            disabled={inactive}
            onClick={(event) => {
              restoreFocusRef.current = event.currentTarget;
              setMessage(null);
              setConfirm({
                action: "disable_github_request",
                resourceId: resource.id,
                sourceKind,
                expectedRevision: current.revision,
              });
            }}
            type="button"
          >
            Stop {sourceLabel} requests
          </Button>
        ) : null}
      </div>
      {canManageLabels && (editing || current?.enabled) ? (
        <CatalogStatus catalog={labels} label="repository labels" />
      ) : null}
      {canManageLabels && editing && catalog ? (
        <div className="space-y-3">
          <SelectField
            className="max-w-xs"
            disabled={inactive}
            emptyOption={{ label: "Choose a label", value: "" }}
            label="Request label"
            onValueChange={(value) => {
              if (value !== selectedId) setSelected(value);
            }}
            options={[
              ...(currentId && !savedLabel
                ? [{ disabled: true, label: savedLabelStatus, value: currentId }]
                : []),
              ...catalog.resources.map(({ id, label }) => ({ label, value: id })),
            ]}
            value={selectedId}
            wrap
          />
          <Button
            className="ui-button-primary"
            disabled={inactive || !option || (current?.enabled && option.id === currentId)}
            onClick={() => {
              if (!option) return;
              setMessage(null);
              void action.run({
                action: "github_request",
                resourceId: resource.id,
                sourceKind,
                expectedRevision: current?.revision ?? 0,
                labelId: Number(option.id),
                labelName: option.label,
              });
            }}
            type="button"
          >
            Save request label
          </Button>
        </div>
      ) : null}
      <DestructiveConfirmationDialog
        actionLabel="Stop new sessions"
        description="No new sessions will start from these requests until you save a request label. Existing sessions and delivery history stay available."
        errorMessage={message?.kind === "error" ? message.text : null}
        onConfirm={() => void disableIntake()}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        open={confirm !== null}
        pending={action.isBusy}
        pendingLabel="Turning off…"
        restoreFocusRef={restoreFocusRef}
        title={`Stop new sessions from ${sourceLabel} requests?`}
      />
      {confirm === null ? <InlineActionMessage message={message} /> : null}
    </div>
  );
}
