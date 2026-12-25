"use client";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { ConnectionEvidence, quietConnectionAction } from "@/features/settings/connection-evidence";
import type { FlashMessage } from "@/features/settings/settings-types";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import type { VercelSaveFailure } from "@/features/settings/vercel-target-picker";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import type {
  DaytonaSandboxConnectionPreview,
  E2BSandboxConnectionPreview,
  SandboxConnectionPreviews,
  SandboxSettingsResponse,
} from "@/lib/sandbox-connections/contracts";
import type { SandboxProvider } from "@/lib/sandbox";
import type {
  VercelSandboxConnectionPreview,
  VercelSandboxCredentials,
} from "@/lib/vercel-sandbox/contracts";

// Its lookup and form code loads only when someone opens the Vercel form, which keeps it
// out of the first load of every Workspace and Settings page that renders this section.
const VercelTargetPicker = lazy(() =>
  import("@/features/settings/vercel-target-picker").then((module) => ({
    default: module.VercelTargetPicker,
  })),
);

const connectionUpdatedAtFormatter = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  year: "numeric",
});

const sandboxActionMessages: Readonly<Record<string, string>> = {
  "Cannot change this sandbox connection while related Wallie work is active.":
    "This connection is in use. Wait for related Wallie work to finish, then try again.",
  "Sandbox connection update is already in progress. Try again shortly.":
    "Sandbox connection update is already in progress. Try again shortly.",
  "Sandbox provider setting changed. Refresh and try again.":
    "The workspace default changed elsewhere. Refresh this page before trying again.",
  "Sandbox acquisition cleanup is still pending.":
    "Wallie is still cleaning up a sandbox from this connection. Try again in a few minutes.",
  "The new key cannot see sandboxes started with the saved key. Use a key from the same account, or try again after they expire.":
    "This key can’t see sandboxes started with the saved key. Use a key from the same account, or try again after they expire (within a day or so).",
  "The sandbox provider refused the saved credentials, so earlier sandboxes cannot be cleaned up.":
    "The provider refused the saved credentials, so Wallie can’t clean up earlier sandboxes. Save a working key for the same account, endpoint or project first.",
  "Sandbox provider is disabled.": "Ask your deployment admin to enable this sandbox provider.",
  "Vercel rejected the token or team access.":
    "Vercel rejected the token or team access. Check both, then try again.",
  "Vercel project not found for that team.":
    "Vercel couldn’t find the project for that team. Check the IDs.",
  // The save route's codes for a check that couldn't finish (network, provider 5xx, deadline).
  "Daytona connection check could not finish.":
    "Wallie couldn’t reach Daytona to check the connection. Try again.",
  "E2B connection check could not finish.":
    "Wallie couldn’t reach E2B to check the connection. Try again.",
  "Vercel connection check could not finish.":
    "Wallie couldn’t reach Vercel to check the connection. Try again.",
};

/** A failed sandbox request: the HTTP status (0 when unreachable) and the server's known error. */
class SandboxRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

const API_KEY_PAGES: Readonly<Record<"daytona" | "e2b", string>> = {
  daytona: "https://app.daytona.io/dashboard/keys",
  e2b: "https://e2b.dev/dashboard?tab=keys",
};

const PROVIDERS: Array<{ description: string; id: SandboxProvider; label: string }> = [
  {
    description: "Vercel-managed microVMs connected to a team and project.",
    id: "vercel",
    label: "Vercel Sandbox",
  },
  {
    description: "E2B managed sandboxes from the base template or one you built.",
    id: "e2b",
    label: "E2B",
  },
  {
    description: "Daytona Cloud or an approved self-hosted control plane.",
    id: "daytona",
    label: "Daytona",
  },
];

/** What a saved, connected provider shows below its summary in Workspace → Integrations. */
export type SandboxConnectionChecksRenderer = (input: {
  active: boolean;
  connectionRevision: string | null;
  provider: SandboxProvider;
  providerLabel: string;
}) => ReactNode;

type Props = {
  canManage: boolean;
  /** Settings only: the factories that use the shown connection, with their sandbox checks. */
  connectionChecks?: SandboxConnectionChecksRenderer;
  onDraftStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  onSettingsChange: (settings: SandboxSettingsResponse) => void;
  setFlashMessage: (message: FlashMessage) => void;
  settings: SandboxSettingsResponse;
  variant?: "onboarding" | "settings";
  workspaceId: string;
};

export function SandboxProviderSection({
  canManage,
  connectionChecks,
  onDraftStateChange,
  onSettingsChange,
  setFlashMessage,
  settings,
  variant = "settings",
  workspaceId,
}: Props) {
  const ProviderHeading = "h3";
  const [apiKeys, setApiKeys] = useState<Record<"daytona" | "e2b", string>>({
    daytona: "",
    e2b: "",
  });
  const [vercelDirty, setVercelDirty] = useState(false);
  const [daytonaDraft, setDaytonaDraft] = useState<{ apiUrl?: string; target?: string } | null>(
    null,
  );
  const [e2bTemplateDraft, setE2bTemplateDraft] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<SandboxProvider | null>(() => {
    if (variant === "onboarding") {
      if (settings.connections[settings.activeProvider]) return settings.activeProvider;
      // A connected provider that isn't the default yet: show it so "Set as workspace default" is one click away.
      return firstConnectedProvider(settings)?.id ?? null;
    }

    return settings.enabledProviders.includes(settings.activeProvider)
      ? settings.activeProvider
      : (settings.enabledProviders[0] ?? null);
  });
  const [replacingProvider, setReplacingProvider] = useState<SandboxProvider | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [disconnectProvider, setDisconnectProvider] = useState<SandboxProvider | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const savedDaytonaApiUrl = settings.connections.daytona?.apiUrl ?? "";
  const savedDaytonaTarget = settings.connections.daytona?.target ?? "";
  const daytonaApiUrl = daytonaDraft?.apiUrl ?? savedDaytonaApiUrl;
  const daytonaTarget = daytonaDraft?.target ?? savedDaytonaTarget;
  const savedE2bTemplate = settings.connections.e2b?.template ?? "";
  const e2bTemplate = e2bTemplateDraft ?? savedE2bTemplate;
  const dirty =
    (selectedProvider === "vercel" && vercelDirty) ||
    apiKeys.e2b.length > 0 ||
    apiKeys.daytona.length > 0 ||
    daytonaApiUrl !== savedDaytonaApiUrl ||
    daytonaTarget !== savedDaytonaTarget ||
    e2bTemplate !== savedE2bTemplate;
  const isPending = pending !== null;
  useEffect(() => {
    onDraftStateChange?.({ dirty, pending: isPending });
  }, [dirty, isPending, onDraftStateChange]);

  async function request<T>(
    url: string,
    init: RequestInit,
    failure: string,
    confirmed: (body: T) => boolean,
  ): Promise<T> {
    const unconfirmed =
      "Couldn’t confirm the sandbox change. Refresh to check the saved connection and default before trying again.";
    const response = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...init.headers },
    }).catch(() => {
      throw new SandboxRequestError(unconfirmed, 0, null);
    });
    const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!response.ok) {
      const code =
        typeof body?.error === "string" && Object.hasOwn(sandboxActionMessages, body.error)
          ? body.error
          : null;
      throw new SandboxRequestError(
        workspaceActionError(response.status, body) ??
          (code ? sandboxActionMessages[code] : undefined) ??
          (response.status >= 500 ? unconfirmed : failure),
        response.status,
        code,
      );
    }
    if (body === null || !confirmed(body)) throw new SandboxRequestError(unconfirmed, 0, null);
    return body;
  }

  function clearSecretDraft(provider: SandboxProvider) {
    if (provider !== "vercel") setApiKeys((current) => ({ ...current, [provider]: "" }));
  }

  function clearConfigDraft(provider: SandboxProvider) {
    if (provider === "daytona") setDaytonaDraft(null);
    if (provider === "e2b") setE2bTemplateDraft(null);
  }

  function startReplace(provider: SandboxProvider) {
    clearSecretDraft(provider);
    setReplacingProvider(provider);
  }

  function cancelReplace(provider: SandboxProvider) {
    clearSecretDraft(provider);
    clearConfigDraft(provider);
    setReplacingProvider(null);
  }

  /**
   * Saves a connection and resolves with the failure, or null once it is saved. With `inline`,
   * the form shows the failure next to its fields instead of in the flash message.
   */
  async function save(
    provider: SandboxProvider,
    body:
      | VercelSandboxCredentials
      | { apiKey: string; apiUrl?: string; target?: string; template?: string },
    { inline = false }: { inline?: boolean } = {},
  ): Promise<VercelSaveFailure | null> {
    if (Object.values(body).some((value) => typeof value === "string" && !value.trim())) {
      const message = `Complete the ${providerLabel(provider)} fields.`;
      if (!inline) setFlashMessage({ kind: "error", text: message });
      return { code: null, message, status: 0 };
    }
    setPending(`save:${provider}`);
    try {
      const result = await request<{
        connection: SandboxConnectionPreviews[SandboxProvider];
        settings?: SandboxSettingsResponse;
      }>(
        `/api/workspaces/${workspaceId}/sandbox-connections/${provider}`,
        { body: JSON.stringify(body), method: "PUT" },
        `Couldn’t save the ${providerLabel(provider)} connection. Check the connection details and try again.`,
        (payload) => Boolean(payload.connection),
      );
      // The server adopts the first connected provider as the workspace default and returns
      // the resulting settings; fall back to patching the one connection if it didn't.
      const nextSettings =
        result.settings?.connections && result.settings.activeProvider
          ? result.settings
          : {
              ...settings,
              connections: { ...settings.connections, [provider]: result.connection },
            };
      onSettingsChange(nextSettings);
      clearSecretDraft(provider);
      clearConfigDraft(provider);
      setReplacingProvider(null);
      setFlashMessage({
        kind: "success",
        text:
          nextSettings.activeProvider === provider && settings.activeProvider !== provider
            ? `${providerLabel(provider)} connected and set as the workspace default.`
            : `${providerLabel(provider)} connection saved.`,
      });
      return null;
    } catch (error) {
      const failure =
        error instanceof SandboxRequestError
          ? { code: error.code, message: error.message, status: error.status }
          : { code: null, message: "Sandbox connection failed.", status: 0 };
      if (!inline) setFlashMessage({ kind: "error", text: failure.message });
      return failure;
    } finally {
      setPending(null);
    }
  }

  async function disconnect(provider: SandboxProvider) {
    setPending(`delete:${provider}`);
    setDisconnectError(null);
    try {
      await request<{ connection: null }>(
        `/api/workspaces/${workspaceId}/sandbox-connections/${provider}`,
        { method: "DELETE" },
        "Couldn’t disconnect the sandbox. Set another provider as the workspace default first if this is your default.",
        (payload) => payload.connection === null,
      );
      onSettingsChange({
        ...settings,
        connections: { ...settings.connections, [provider]: null },
      });
      clearConfigDraft(provider);
      setReplacingProvider((current) => (current === provider ? null : current));
      setDisconnectProvider(null);
      setFlashMessage({ kind: "success", text: `${providerLabel(provider)} disconnected.` });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sandbox disconnect failed.";
      setDisconnectError(message);
    } finally {
      setPending(null);
    }
  }

  async function activate(provider: SandboxProvider) {
    setPending(`activate:${provider}`);
    try {
      const result = await request<SandboxSettingsResponse>(
        `/api/workspaces/${workspaceId}/sandbox-settings`,
        {
          body: JSON.stringify({ activeProvider: provider, expectedRevision: settings.revision }),
          method: "PATCH",
        },
        "Couldn’t change the workspace default. Check that the selected provider is connected, then try again.",
        (payload) => payload.activeProvider === provider && Boolean(payload.connections),
      );
      onSettingsChange(result);
      setFlashMessage({
        kind: "success",
        text: `${providerLabel(provider)} is now the workspace default.`,
      });
    } catch (error) {
      setFlashMessage({
        kind: "error",
        text: error instanceof Error ? error.message : "Sandbox provider switch failed.",
      });
    } finally {
      setPending(null);
    }
  }

  const enabledProviders = PROVIDERS.filter((provider) =>
    settings.enabledProviders.includes(provider.id),
  );

  function connectionStatus(provider: SandboxProvider) {
    const connection = settings.connections[provider];
    const active = settings.activeProvider === provider;
    const connected = connection?.status === "connected";
    return {
      active,
      connected,
      connection,
    } as const;
  }

  function selectProvider(provider: SandboxProvider) {
    if (selectedProvider) clearSecretDraft(selectedProvider);
    setSelectedProvider(provider);
    setReplacingProvider(null);
    setDisconnectProvider(null);
    setDisconnectError(null);
  }

  function providerForm(provider: SandboxProvider, cancellable: boolean) {
    const onCancel = cancellable ? () => cancelReplace(provider) : undefined;
    return provider === "vercel" ? (
      <Suspense
        fallback={
          <p className="text-xs text-muted" role="status">
            Loading the Vercel form…
          </p>
        }
      >
        <VercelTargetPicker
          connection={settings.connections.vercel}
          disabled={isPending}
          isSaving={pending === "save:vercel"}
          onCancel={onCancel}
          onDirtyChange={onDraftStateChange ? setVercelDirty : undefined}
          onSave={(credentials) => save("vercel", credentials, { inline: true })}
          workspaceId={workspaceId}
        />
      </Suspense>
    ) : provider === "e2b" ? (
      <ProviderForm>
        <SecretInput
          apiKeyPage={API_KEY_PAGES.e2b}
          label="API key"
          onChange={(value) => setApiKeys((current) => ({ ...current, e2b: value }))}
          value={apiKeys.e2b}
        />
        <TextInput
          disabled={isPending}
          hint="Leave blank for E2B’s base template. To give runs more memory, enter a template built in this E2B account."
          label="Template (optional)"
          onChange={setE2bTemplateDraft}
          value={e2bTemplate}
        />
        <FormActions
          disabled={pending !== null}
          onCancel={onCancel}
          onSave={() =>
            void save("e2b", { apiKey: apiKeys.e2b, template: e2bTemplate.trim() || undefined })
          }
        />
      </ProviderForm>
    ) : (
      <ProviderForm>
        <SecretInput
          apiKeyPage={API_KEY_PAGES.daytona}
          disabled={isPending}
          label="API key"
          onChange={(value) => setApiKeys((current) => ({ ...current, daytona: value }))}
          value={apiKeys.daytona}
        />
        <TextInput
          disabled={isPending}
          label="API URL (optional)"
          onChange={(apiUrl) => setDaytonaDraft((current) => ({ ...current, apiUrl }))}
          value={daytonaApiUrl}
        />
        <TextInput
          disabled={isPending}
          label="Target (optional)"
          onChange={(target) => setDaytonaDraft((current) => ({ ...current, target }))}
          value={daytonaTarget}
        />
        <FormActions
          disabled={pending !== null}
          onCancel={onCancel}
          onSave={() =>
            void save("daytona", {
              apiKey: apiKeys.daytona,
              apiUrl: daytonaApiUrl || undefined,
              target: daytonaTarget || undefined,
            })
          }
        />
      </ProviderForm>
    );
  }

  const selectedStatus = selectedProvider ? connectionStatus(selectedProvider) : null;
  const selectedConfigured = Boolean(selectedStatus?.connection);
  const selectedReplacing =
    selectedConfigured && selectedProvider !== null && replacingProvider === selectedProvider;

  return (
    <SandboxSectionShell dirty={dirty} settings={settings} variant={variant}>
      <div className="space-y-5">
        <div className="space-y-6">
          {enabledProviders.length ? (
            <fieldset>
              <legend className="text-[13px] font-semibold text-foreground">
                Choose a provider to configure
              </legend>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {enabledProviders.map((provider) => {
                  const status = connectionStatus(provider.id);
                  return (
                    <label
                      className="block min-w-0 flex-[1_1_11rem] cursor-pointer"
                      key={provider.id}
                    >
                      <input
                        checked={selectedProvider === provider.id}
                        className="peer sr-only"
                        disabled={isPending}
                        name="sandbox-provider"
                        onChange={() => selectProvider(provider.id)}
                        type="radio"
                        value={provider.id}
                      />
                      <span
                        className={`block h-full rounded-content border p-3 transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent ${
                          selectedProvider === provider.id
                            ? "border-accent bg-accent-soft"
                            : "border-border bg-sheet hover:border-border-strong"
                        }`}
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13px] font-semibold text-foreground">
                            {provider.label}
                          </span>
                          {status.active && status.connected ? (
                            <ConnectionEvidence label="Workspace default" state="ready" />
                          ) : status.connected ? (
                            <ConnectionEvidence label="Connected" state="ready" />
                          ) : status.connection ? (
                            <ConnectionEvidence label="Needs attention" state="attention" />
                          ) : null}
                        </span>
                        <span className="mt-1.5 block text-xs leading-5 text-muted">
                          {provider.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : (
            <p className="type-secondary text-muted" role="status">
              No sandbox providers are enabled. Ask your deployment admin to enable one.
            </p>
          )}

          {selectedProvider && selectedStatus ? (
            <div className="ui-sheet w-full min-w-0 space-y-3 p-3 sm:p-4">
              {selectedStatus.connection?.status === "error" ? (
                <p className="text-xs text-danger">
                  {selectedStatus.connection.lastValidationError ===
                  "Vercel rejected the token or team access."
                    ? "Vercel rejected the token or team access. "
                    : "Wallie couldn’t validate the saved connection. "}
                  {canManage
                    ? "Use Replace connection to update it."
                    : "Ask a workspace owner or admin to replace it."}
                </p>
              ) : null}
              {selectedConfigured && !selectedReplacing ? (
                <SavedConnectionSummary
                  canManage={canManage}
                  disabled={pending !== null}
                  disconnectError={disconnectError}
                  disconnectOpen={disconnectProvider === selectedProvider}
                  disconnectPending={pending === `delete:${selectedProvider}`}
                  onActivate={() => void activate(selectedProvider)}
                  onDisconnect={() => void disconnect(selectedProvider)}
                  onDisconnectOpenChange={(open) => {
                    setDisconnectError(null);
                    setDisconnectProvider(open ? selectedProvider : null);
                  }}
                  onReplace={() => startReplace(selectedProvider)}
                  heading={ProviderHeading}
                  provider={selectedProvider}
                  activeProvider={settings.activeProvider}
                  checks={
                    variant === "settings" &&
                    connectionChecks &&
                    selectedStatus.connected &&
                    selectedStatus.connection
                      ? connectionChecks({
                          active: selectedStatus.active,
                          connectionRevision: selectedStatus.connection.connectionRevision ?? null,
                          provider: selectedProvider,
                          providerLabel: providerLabel(selectedProvider),
                        })
                      : null
                  }
                  status={selectedStatus}
                />
              ) : (
                <>
                  <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
                    <div className="min-w-0">
                      <ProviderHeading className={settingsSubheadingClass}>
                        {selectedReplacing
                          ? `Replace the ${providerLabel(selectedProvider)} connection`
                          : `Connect ${providerLabel(selectedProvider)}`}
                      </ProviderHeading>
                    </div>
                    <ProviderActions
                      canManage={canManage}
                      disabled={pending !== null}
                      disconnectError={disconnectError}
                      disconnectOpen={disconnectProvider === selectedProvider}
                      disconnectPending={pending === `delete:${selectedProvider}`}
                      onDisconnectOpenChange={(open) => {
                        setDisconnectError(null);
                        setDisconnectProvider(open ? selectedProvider : null);
                      }}
                      onActivate={() => void activate(selectedProvider)}
                      onDisconnect={() => void disconnect(selectedProvider)}
                      provider={selectedProvider}
                      activeProvider={settings.activeProvider}
                      status={selectedStatus}
                    />
                  </div>
                  <ProviderDisconnectGuidance
                    visible={selectedStatus.active && Boolean(selectedStatus.connection)}
                  />
                  {canManage ? providerForm(selectedProvider, selectedReplacing) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </SandboxSectionShell>
  );
}

/** Settings wraps the section in a disclosure; onboarding's step heading already names it. */
function SandboxSectionShell({
  children,
  dirty,
  settings,
  variant,
}: {
  children: ReactNode;
  dirty: boolean;
  settings: SandboxSettingsResponse;
  variant: "onboarding" | "settings";
}) {
  if (variant === "onboarding") {
    return (
      <section aria-label="Sandbox providers" className="scroll-mt-8" id="sandbox">
        {children}
      </section>
    );
  }
  return (
    <Section
      anchorId="sandbox"
      disclosure={{
        attention: dirty ? "Unsaved changes" : undefined,
        open: dirty,
        summary: disclosureSummary(settings),
      }}
      tagline="Manage the workspace’s sandbox connections and default provider."
      title="Sandbox connections"
    >
      {children}
    </Section>
  );
}

function firstConnectedProvider(settings: SandboxSettingsResponse) {
  return PROVIDERS.find(
    ({ id }) =>
      settings.enabledProviders.includes(id) && settings.connections[id]?.status === "connected",
  );
}

function disclosureSummary(settings: SandboxSettingsResponse) {
  if (settings.connections[settings.activeProvider]) {
    return `${providerLabel(settings.activeProvider)} · Workspace default`;
  }
  const connected = firstConnectedProvider(settings);
  return connected ? `${connected.label} · Not the workspace default` : "No sandbox connected";
}

function SavedConnectionSummary({
  heading: Heading,
  activeProvider,
  canManage,
  checks,
  disabled,
  disconnectError,
  disconnectOpen,
  disconnectPending,
  onActivate,
  onDisconnect,
  onDisconnectOpenChange,
  onReplace,
  provider,
  status,
}: {
  heading: "h3";
  activeProvider: SandboxProvider;
  canManage: boolean;
  disabled: boolean;
  disconnectError: string | null;
  disconnectOpen: boolean;
  disconnectPending: boolean;
  onActivate: () => void;
  onDisconnect: () => void;
  onDisconnectOpenChange: (open: boolean) => void;
  onReplace: () => void;
  provider: SandboxProvider;
  checks: ReactNode;
  status: {
    active: boolean;
    connected: boolean;
    connection: SandboxConnectionPreviews[SandboxProvider];
  };
}) {
  const connection = status.connection;
  if (!connection) return null;
  const vercel = provider === "vercel" ? (connection as VercelSandboxConnectionPreview) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
        <div className="min-w-0 space-y-1">
          <Heading className={settingsSubheadingClass}>
            {providerLabel(provider)} {status.connected ? "connected" : "saved"}
          </Heading>
          {vercel ? (
            <p className="type-secondary break-words text-muted">
              {vercel.projectName
                ? `Project: ${vercel.projectName}`
                : "Connected project · name unavailable"}
            </p>
          ) : null}
          <p className="font-mono text-xs text-muted">{secretPreview(provider, connection)}</p>
          <p className="text-xs text-muted">
            Updated {connectionUpdatedAtFormatter.format(new Date(connection.updatedAt))}
          </p>
        </div>
        <ProviderActions
          activeProvider={activeProvider}
          canManage={canManage}
          disabled={disabled}
          disconnectError={disconnectError}
          disconnectOpen={disconnectOpen}
          disconnectPending={disconnectPending}
          onActivate={onActivate}
          onDisconnect={onDisconnect}
          onDisconnectOpenChange={onDisconnectOpenChange}
          onReplace={canManage ? onReplace : undefined}
          provider={provider}
          status={status}
        />
      </div>
      <ProviderDisconnectGuidance visible={status.active && Boolean(status.connection)} />
      <ConnectionMetadata connection={connection} provider={provider} />
      {checks}
    </div>
  );
}

function ConnectionMetadata({
  connection,
  provider,
}: {
  connection: NonNullable<SandboxConnectionPreviews[SandboxProvider]>;
  provider: SandboxProvider;
}) {
  if (provider === "vercel") {
    const vercel = connection as VercelSandboxConnectionPreview;
    return (
      <MetadataList variant="compact">
        <MetadataItem label="Team ID" copyValue={vercel.teamId} />
        <MetadataItem label="Project ID" copyValue={vercel.projectId} />
      </MetadataList>
    );
  }
  if (provider === "daytona") {
    const daytona = connection as DaytonaSandboxConnectionPreview;
    const rows = [
      daytona.apiUrl ? { label: "API URL", value: daytona.apiUrl } : null,
      daytona.target ? { label: "Target", value: daytona.target } : null,
    ].filter((row): row is { label: string; value: string } => row !== null);
    if (rows.length === 0) return null;
    return (
      <MetadataList variant="compact">
        {rows.map(({ label, value }) => (
          <MetadataItem key={label} label={label} copyValue={value} />
        ))}
      </MetadataList>
    );
  }
  const { template } = connection as E2BSandboxConnectionPreview;
  if (!template) return null;
  return (
    <MetadataList variant="compact">
      <MetadataItem label="Template" copyValue={template} />
    </MetadataList>
  );
}

function ProviderActions({
  activeProvider,
  canManage,
  disabled,
  disconnectError,
  disconnectOpen,
  disconnectPending,
  onActivate,
  onDisconnect,
  onDisconnectOpenChange,
  onReplace,
  provider,
  status,
}: {
  activeProvider: SandboxProvider;
  canManage: boolean;
  disabled: boolean;
  disconnectError: string | null;
  disconnectOpen: boolean;
  disconnectPending: boolean;
  onActivate: () => void;
  onDisconnect: () => void;
  onDisconnectOpenChange: (open: boolean) => void;
  onReplace?: () => void;
  provider: SandboxProvider;
  status: {
    active: boolean;
    connected: boolean;
    connection: SandboxConnectionPreviews[SandboxProvider];
  };
}) {
  return (
    <div className="flex flex-wrap gap-2 sm:justify-end">
      {canManage && status.connected && !status.active ? (
        <>
          <p className="w-full text-xs text-muted">
            Saved connections and factory drafts won’t change.
          </p>
          <Button
            className="ui-button-primary"
            disabled={disabled}
            onClick={onActivate}
            type="button"
          >
            Set as workspace default
          </Button>
        </>
      ) : null}
      {canManage && status.connection && !status.active ? (
        <DestructiveConfirmationDialog
          actionLabel={`Disconnect ${providerLabel(provider)}`}
          cancelLabel="Keep connection"
          description={`This removes the saved ${providerLabel(provider)} connection. The workspace default stays ${providerLabel(activeProvider)}. Factories using ${providerLabel(provider)} will need a working connection to run.`}
          errorMessage={disconnectError}
          onConfirm={onDisconnect}
          onOpenChange={onDisconnectOpenChange}
          open={disconnectOpen}
          pending={disconnectPending}
          pendingLabel="Disconnecting…"
          title={`Disconnect ${providerLabel(provider)}?`}
          trigger={
            <button
              aria-label={`Disconnect ${providerLabel(provider)}`}
              className={quietConnectionAction}
              disabled={disabled}
              type="button"
            >
              Disconnect
            </button>
          }
        />
      ) : null}
      {onReplace ? (
        <Button className="ui-button" disabled={disabled} onClick={onReplace} type="button">
          Replace connection
        </Button>
      ) : null}
    </div>
  );
}

function ProviderDisconnectGuidance({ visible }: { visible: boolean }) {
  if (!visible) return null;

  return (
    <p className="text-xs leading-5 text-muted">
      Set another connected provider as the workspace default before disconnecting this one.
    </p>
  );
}

function ProviderForm({ children }: { children: ReactNode }) {
  return <div className="space-y-3">{children}</div>;
}

function TextInput({
  apiKeyPage,
  disabled,
  hint,
  label,
  onChange,
  type = "text",
  value,
}: {
  /** The provider's page for creating an API key, linked under the field. */
  apiKeyPage?: string;
  disabled?: boolean;
  hint?: string;
  label: string;
  onChange: (value: string) => void;
  type?: "password" | "text";
  value: string;
}) {
  const hintId = useId();
  return (
    <div className="space-y-1.5">
      <label className="block space-y-1.5">
        <span className="text-xs font-medium text-foreground">{label}</span>
        <input
          aria-describedby={hint ? hintId : undefined}
          autoComplete="off"
          className="ui-input"
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          type={type}
          value={value}
        />
      </label>
      {hint ? (
        <p className="text-xs leading-5 text-muted" id={hintId}>
          {hint}
        </p>
      ) : null}
      {apiKeyPage ? (
        <p className="text-xs leading-5 text-muted">
          <a
            className="font-medium underline underline-offset-2 hover:text-foreground"
            href={apiKeyPage}
            rel="noreferrer"
            target="_blank"
          >
            Get an API key
            <ArrowUpRightIcon className="-me-0.5 ms-0.5 inline-block size-3.5 align-[-0.2em]" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      ) : null}
    </div>
  );
}

function SecretInput(props: Parameters<typeof TextInput>[0]) {
  return <TextInput {...props} type="password" />;
}

function FormActions({
  disabled,
  onCancel,
  onSave,
}: {
  disabled: boolean;
  onCancel?: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button className="ui-button-primary" disabled={disabled} onClick={onSave} type="button">
        Save connection
      </Button>
      {onCancel ? (
        <Button className="ui-button" disabled={disabled} onClick={onCancel} type="button">
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

function secretPreview(
  provider: SandboxProvider,
  connection: NonNullable<SandboxConnectionPreviews[SandboxProvider]>,
) {
  const preview =
    provider === "vercel"
      ? (connection as VercelSandboxConnectionPreview).tokenPreview
      : (connection as E2BSandboxConnectionPreview).apiKeyPreview;
  return displaySecretPreview(preview);
}

function displaySecretPreview(preview: string | null) {
  if (!preview) return "preview unavailable";
  // `buildSecretPreview` only returns the complete secret when length <= 6.
  if (preview.length <= 6) return "••••";
  return preview;
}

function providerLabel(provider: SandboxProvider) {
  return PROVIDERS.find((candidate) => candidate.id === provider)?.label ?? provider;
}
