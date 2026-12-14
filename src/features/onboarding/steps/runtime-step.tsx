"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import type {
  AgentConfigFieldErrors,
  BatchUpsertAgentConfigErrorResponse,
  BatchUpsertAgentConfigRequest,
  BatchUpsertAgentConfigResponse,
} from "@/app/api/agent-config/route";
import {
  AGENT_CONFIG_VISIBLE_FIELDS,
  AGENT_EFFORT_SELECT_OPTIONS,
  AGENT_PROVIDER_LABELS,
  AgentProviderLogo,
} from "@/components/shared/agent-provider-options";
import { Disclosure } from "@/components/ui/disclosure";
import { ignorePasswordManagers } from "@/components/ui/password-manager";
import { SelectField, type SelectOption } from "@/components/ui/select";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import {
  buildRuntimeReadiness,
  resolveAgentConfigValue,
  withSavedAgentConfigKeys,
  type AgentConfigMap,
} from "@/features/onboarding/runtime-readiness";
import { buildAgentCheckRows } from "@/features/onboarding/setup-check-rows";
import { SetupCheckTable } from "@/features/onboarding/setup-check-table";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { useReportStepDraft } from "@/features/onboarding/use-report-step-draft";
import type { ClaudeCodeConnectionStatus } from "@/features/settings/claude-code-connection-panel";
import type { CodexConnectionStatus } from "@/features/settings/codex-connection-panel";
import type { CursorConnectionStatus } from "@/features/settings/cursor-connection-panel";
import {
  ModelCatalogPicker,
  ModelCatalogWarning,
  usesOpenRouterCatalog,
} from "@/features/settings/model-catalog-picker";
import type {
  OpenCodeConnectionStatus,
  OpenCodeDraftState,
} from "@/features/settings/opencode-connection-panel";
import { ProviderAccessPanel } from "@/features/settings/provider-access-panel";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import {
  type AgentConfigKey,
  AGENT_CONFIG_LIMITS,
  AGENT_PROVIDER_DISPLAY_ORDER,
  ALLOWED_AGENT_CONFIG_KEYS,
  NEW_WORKSPACE_AGENT_PROVIDER,
  RECOMMENDED_AGENT_CONFIG_DEFAULTS,
  STALL_TIMEOUT_MINUTE_LIMITS,
  UNSET_AGENT_PROVIDER_FALLBACK,
  agentProviderSupportsEffort,
  getRecommendedAgentModel,
  modelMatchesProvider,
  normalizeAgentProviderName,
  stallTimeoutMinutesToMs,
  type AgentProvider,
} from "@/lib/agent-config/contracts";
import {
  type AgentConfigDrafts,
  agentConfigValueToDraft,
  applyAgentConfigDraftChange,
  draftFollowsRecommendedModel,
  parseAgentConfigDraft,
  pendingAgentProviderPersistValue,
} from "@/lib/agent-config/drafts";
import { agentModelCatalogEntries } from "@/lib/agent-config/model-catalog";
import { selectCodexAuthSandboxProvider } from "@/lib/codex/auth-sandbox-selection";
import { discoverCursorModels } from "@/lib/cursor/client";
import { cn } from "@/lib/utils";

import { runtimeStepActionState } from "./action-states";
import type { OnboardingStepProps } from "./types";

type FieldType = "number" | "select" | "text";

type FieldDescriptor = {
  configKey: AgentConfigKey;
  description: string;
  label: string;
  options?: readonly SelectOption[];
  placeholder?: string;
  type: FieldType;
};

/** One line per provider card: what the agent runs on and what it asks for. */
const AGENT_PROVIDER_CARD_DESCRIPTIONS = {
  opencode: "Open-source agent. Runs OpenRouter models with your API key.",
  codex: "OpenAI’s agent. Sign in with ChatGPT or use an OpenAI key.",
  "claude-code": "Anthropic’s agent. Uses your Anthropic API key.",
  cursor: "Cursor’s agent. Uses the models on your Cursor plan.",
  pi: "Minimal agent. Uses the same provider keys as OpenCode.",
} as const satisfies Record<AgentProvider, string>;

function buildAgentConfigDrafts(agentConfig: AgentConfigMap): AgentConfigDrafts {
  return {
    agent_provider: agentConfigValueToDraft(
      "agent_provider",
      resolveAgentConfigValue("agent_provider", agentConfig),
    ),
    agent_model: agentConfigValueToDraft(
      "agent_model",
      resolveAgentConfigValue("agent_model", agentConfig),
    ),
    agent_effort: agentConfigValueToDraft(
      "agent_effort",
      resolveAgentConfigValue("agent_effort", agentConfig),
    ),
    concurrency_limit: agentConfigValueToDraft(
      "concurrency_limit",
      resolveAgentConfigValue("concurrency_limit", agentConfig),
    ),
    stall_timeout_ms: agentConfigValueToDraft(
      "stall_timeout_ms",
      resolveAgentConfigValue("stall_timeout_ms", agentConfig),
    ),
    max_retries: agentConfigValueToDraft(
      "max_retries",
      resolveAgentConfigValue("max_retries", agentConfig),
    ),
  };
}

function draftValueToConfigMap(drafts: AgentConfigDrafts, fields: readonly FieldDescriptor[]) {
  const config: AgentConfigMap = {};
  for (const field of fields) {
    const draft = drafts[field.configKey].trim();
    if (field.type !== "number") {
      config[field.configKey] = draft;
      continue;
    }
    config[field.configKey] =
      field.configKey === "stall_timeout_ms"
        ? stallTimeoutMinutesToMs(Number(draft))
        : Number(draft);
  }
  return config;
}

export function isAgentConfigDraftDirty(
  configKey: AgentConfigKey,
  type: FieldType,
  draft: string,
  savedDraft: string,
): boolean {
  const validation = parseAgentConfigDraft(configKey, type, draft);
  if (!validation.ok) {
    return draft !== savedDraft;
  }
  return agentConfigValueToDraft(configKey, validation.value) !== savedDraft;
}

function runtimeReadinessFromData(data: WorkspaceOnboardingData, agentConfig = data.agentConfig) {
  return buildRuntimeReadiness({
    agentConfig,
    claudeCodeConnection: data.setupHealth.claudeCodeConnection,
    codexConnection: data.setupHealth.codexConnection,
    cursorConnection: data.setupHealth.cursorConnection,
    openCodeConnection: data.setupHealth.openCodeConnection,
    primaryRepositoryId: data.setupHealth.primaryRepositoryProfile.repositoryId,
    repositorySetup: data.setupHealth.repositorySetup,
  });
}

function updateAgentConfigInData(
  currentData: WorkspaceOnboardingData,
  entries: Array<{ key: string; value: unknown }>,
): WorkspaceOnboardingData {
  const agentConfig = { ...currentData.agentConfig };
  for (const entry of entries) {
    if (ALLOWED_AGENT_CONFIG_KEYS.includes(entry.key as AgentConfigKey)) {
      agentConfig[entry.key as AgentConfigKey] = entry.value;
    }
  }
  const configuredKeys = withSavedAgentConfigKeys(
    currentData.setupHealth.agentConfig.configuredKeys,
    entries,
  );

  return {
    ...currentData,
    agentConfig,
    setupHealth: {
      ...currentData.setupHealth,
      agentConfig: {
        configured: configuredKeys.length > 0,
        configuredKeys,
        status: configuredKeys.length > 0 ? "present" : "missing",
        values: agentConfig,
      },
    },
  };
}

function updateCodexConnectionInData(
  currentData: WorkspaceOnboardingData,
  status: CodexConnectionStatus,
): WorkspaceOnboardingData {
  const expiredOrReconnect = Boolean(status.expired || status.reconnectRequired);
  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      codexConnection: {
        accountEmail: status.accountEmail ?? null,
        checkedAt: status.checkedAt,
        connected: status.connected,
        credentialType: status.credentialType ?? null,
        expiresAt: status.expiresAt ?? null,
        reconnectReason: status.reconnectReason ?? null,
        reconnectRequired: status.reconnectRequired ?? false,
        status: status.connected ? "connected" : expiredOrReconnect ? "expired" : "missing",
        updatedAt: status.updatedAt ?? null,
      },
    },
  };
}

function updateClaudeCodeConnectionInData(
  currentData: WorkspaceOnboardingData,
  status: ClaudeCodeConnectionStatus,
): WorkspaceOnboardingData {
  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      claudeCodeConnection: {
        checkedAt: status.checkedAt,
        connected: status.connected,
        status: status.connected ? "connected" : "missing",
        updatedAt: status.updatedAt ?? null,
      },
    },
  };
}

function updateCursorConnectionInData(
  currentData: WorkspaceOnboardingData,
  status: CursorConnectionStatus,
): WorkspaceOnboardingData {
  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      cursorConnection: {
        accountEmail: status.accountEmail ?? null,
        checkedAt: status.checkedAt,
        connected: status.connected,
        expiresAt: status.expiresAt ?? null,
        reconnectReason: status.reconnectReason ?? null,
        reconnectRequired: status.reconnectRequired ?? false,
        status: status.connected
          ? "connected"
          : status.expired || status.reconnectRequired
            ? "expired"
            : "missing",
        updatedAt: status.updatedAt ?? null,
      },
    },
  };
}

function updateOpenCodeConnectionInData(
  currentData: WorkspaceOnboardingData,
  status: OpenCodeConnectionStatus,
): WorkspaceOnboardingData {
  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      openCodeConnection: {
        checkedAt: status.checkedAt,
        connected: status.connected,
        providers: status.providers ?? currentData.setupHealth.openCodeConnection.providers,
        status: status.connected ? "connected" : "missing",
        updatedAt: status.updatedAt ?? null,
      },
    },
  };
}

const AGENT_CONFIG_FIELDS: FieldDescriptor[] = [
  {
    configKey: "agent_provider",
    description: AGENT_CONFIG_VISIBLE_FIELDS.agent_provider.description,
    label: AGENT_CONFIG_VISIBLE_FIELDS.agent_provider.label,
    type: "select",
  },
  {
    configKey: "agent_model",
    description: AGENT_CONFIG_VISIBLE_FIELDS.agent_model.description,
    label: AGENT_CONFIG_VISIBLE_FIELDS.agent_model.label,
    placeholder: RECOMMENDED_AGENT_CONFIG_DEFAULTS.agent_model,
    type: "text",
  },
  {
    configKey: "agent_effort",
    description: AGENT_CONFIG_VISIBLE_FIELDS.agent_effort.description,
    label: AGENT_CONFIG_VISIBLE_FIELDS.agent_effort.label,
    options: AGENT_EFFORT_SELECT_OPTIONS,
    type: "select",
  },
  {
    configKey: "concurrency_limit",
    description: `Parallel agent jobs across the whole workspace (${AGENT_CONFIG_LIMITS.concurrency_limit.min}-${AGENT_CONFIG_LIMITS.concurrency_limit.max}).`,
    label: "Concurrency",
    placeholder: String(RECOMMENDED_AGENT_CONFIG_DEFAULTS.concurrency_limit),
    type: "number",
  },
  {
    configKey: "stall_timeout_ms",
    description: `Stall timeout in minutes (${STALL_TIMEOUT_MINUTE_LIMITS.min}-${STALL_TIMEOUT_MINUTE_LIMITS.max}).`,
    label: "Stall timeout (minutes)",
    placeholder: agentConfigValueToDraft(
      "stall_timeout_ms",
      RECOMMENDED_AGENT_CONFIG_DEFAULTS.stall_timeout_ms,
    ),
    type: "number",
  },
  {
    configKey: "max_retries",
    description: `Automatic retries (${AGENT_CONFIG_LIMITS.max_retries.min}-${AGENT_CONFIG_LIMITS.max_retries.max}).`,
    label: "Max retries",
    placeholder: String(RECOMMENDED_AGENT_CONFIG_DEFAULTS.max_retries),
    type: "number",
  },
];

const MODEL_FIELD_KEYS = new Set<AgentConfigKey>(["agent_model", "agent_effort"]);
const ADVANCED_FIELD_KEYS = new Set<AgentConfigKey>([
  "concurrency_limit",
  "stall_timeout_ms",
  "max_retries",
]);

const SAVE_FAILED = "Couldn’t save agent settings. Your edits are still here.";
const UNSAVED_KEY = "Save or clear the API key you entered before continuing.";

type FieldStatus = {
  draft: string;
  field: FieldDescriptor;
  isDirty: boolean;
  validation: ReturnType<typeof parseAgentConfigDraft>;
  validationError: string | null;
};

export default function RuntimeStep({
  data,
  isSaving,
  onDataChange,
  onDraftStateChange,
  onSelectStep,
  onStepActionStateChange,
}: OnboardingStepProps) {
  const [drafts, setDrafts] = useState<AgentConfigDrafts>(() =>
    buildAgentConfigDrafts(data.agentConfig),
  );
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [serverFieldErrors, setServerFieldErrors] = useState<AgentConfigFieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [openCodeDraft, setOpenCodeDraft] = useState<OpenCodeDraftState | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const providerHeadingId = useId();
  const accessHeadingId = useId();
  const checksHeadingId = useId();
  const handleCodexStatusChange = useCallback(
    (status: CodexConnectionStatus) =>
      onDataChange((current) => updateCodexConnectionInData(current, status)),
    [onDataChange],
  );
  const handleClaudeCodeStatusChange = useCallback(
    (status: ClaudeCodeConnectionStatus) =>
      onDataChange((current) => updateClaudeCodeConnectionInData(current, status)),
    [onDataChange],
  );
  const handleCursorStatusChange = useCallback(
    (status: CursorConnectionStatus) =>
      onDataChange((current) => updateCursorConnectionInData(current, status)),
    [onDataChange],
  );
  const handleOpenCodeStatusChange = useCallback(
    (status: OpenCodeConnectionStatus) =>
      onDataChange((current) => updateOpenCodeConnectionInData(current, status)),
    [onDataChange],
  );
  const selectedDraftProvider =
    normalizeAgentProviderName(drafts.agent_provider) ?? UNSET_AGENT_PROVIDER_FALLBACK;
  const [cursorModels, setCursorModels] = useState<SelectOption[]>([]);
  useEffect(() => {
    if (selectedDraftProvider !== "cursor" || !data.setupHealth.cursorConnection?.connected) return;
    const controller = new AbortController();
    void discoverCursorModels(controller.signal)
      .then(({ connectionStatus, models }) => {
        setCursorModels(models);
        if (connectionStatus) handleCursorStatusChange(connectionStatus);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [
    data.setupHealth.cursorConnection?.connected,
    handleCursorStatusChange,
    selectedDraftProvider,
  ]);
  const fields = useMemo(
    () =>
      AGENT_CONFIG_FIELDS.filter(
        (field) =>
          field.configKey !== "agent_effort" || agentProviderSupportsEffort(selectedDraftProvider),
      ),
    [selectedDraftProvider],
  );
  const savedDrafts = buildAgentConfigDrafts(data.agentConfig);
  const fieldStatuses: FieldStatus[] = fields.map((field) => {
    const draft = drafts[field.configKey];
    const validation = parseAgentConfigDraft(field.configKey, field.type, draft);
    // With no saved model, the selected provider's recommendation is not an
    // edit: saving it would pin today's id instead of following the catalog.
    const followsRecommendation =
      field.configKey === "agent_model" &&
      draftFollowsRecommendedModel(data.agentConfig.agent_model, draft, selectedDraftProvider);
    const isDirty =
      !followsRecommendation &&
      isAgentConfigDraftDirty(field.configKey, field.type, draft, savedDrafts[field.configKey]);
    return {
      draft,
      field,
      isDirty,
      validation,
      validationError: validation.ok
        ? (serverFieldErrors[field.configKey] ?? null)
        : validation.error,
    };
  });
  const modelFieldStatuses = fieldStatuses.filter((status) =>
    MODEL_FIELD_KEYS.has(status.field.configKey),
  );
  const advancedFieldStatuses = fieldStatuses.filter((status) =>
    ADVANCED_FIELD_KEYS.has(status.field.configKey),
  );
  const providerError =
    fieldStatuses.find((status) => status.field.configKey === "agent_provider")?.validationError ??
    null;
  const hasInvalidDrafts = fieldStatuses.some((status) => status.validationError !== null);
  const hasUnsavedDrafts = fieldStatuses.some((status) => status.isDirty);
  const draftConfig = useMemo(() => draftValueToConfigMap(drafts, fields), [drafts, fields]);
  const readiness = useMemo(() => runtimeReadinessFromData(data, draftConfig), [data, draftConfig]);
  const selectedProvider = readiness.provider;
  const sandboxConnectionHref = "#sandbox";
  const usesProviderKeys = selectedProvider === "opencode" || selectedProvider === "pi";
  // Only a typed key counts: a provider ID edit on its own has nothing to save or lose.
  const hasUnsavedCredential = usesProviderKeys && openCodeDraft?.unsavedCredential === true;
  const fieldsDisabled = !data.canManage || saving || isSaving;
  const checkRows = useMemo(() => buildAgentCheckRows(data, readiness), [data, readiness]);

  const dirty = hasUnsavedDrafts || hasUnsavedCredential;
  const pending = saving || (usesProviderKeys && openCodeDraft?.pending === true);
  useReportStepDraft(onDraftStateChange, { dirty, pending });
  useReportStepActionState(onStepActionStateChange, {
    ...runtimeStepActionState(data, {
      canComplete: readiness.canComplete,
      hasInvalidDrafts,
      hasUnsavedCredential,
      hasUnsavedDrafts,
    }),
    // "Save and continue": the footer saves the changed settings, then advances.
    ...(hasUnsavedDrafts ? { onBeforeContinue: saveAgentSettings } : {}),
  });

  useEffect(() => {
    if (runtimeError) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [runtimeError]);

  function handleFieldChange(key: AgentConfigKey, next: string) {
    setDrafts((current) => applyAgentConfigDraftChange(current, key, next));
    setRuntimeError(null);
    setServerFieldErrors((current) => {
      if (!current[key]) return current;
      const nextErrors = { ...current };
      delete nextErrors[key];
      return nextErrors;
    });
  }

  /** Saves the changed agent settings; resolves true when the footer may advance. */
  async function saveAgentSettings(): Promise<boolean> {
    if (!data.canManage || saving || isSaving) return false;
    if (hasInvalidDrafts) {
      setRuntimeError("Fix the highlighted agent settings before continuing.");
      return false;
    }
    if (hasUnsavedCredential) {
      setRuntimeError(UNSAVED_KEY);
      return false;
    }
    const config: BatchUpsertAgentConfigRequest["config"] = {};
    for (const status of fieldStatuses) {
      if (!status.isDirty || !status.validation.ok) continue;
      config[status.field.configKey] = status.validation.value;
    }
    const pendingProvider = pendingAgentProviderPersistValue(
      data.agentConfig.agent_provider,
      drafts.agent_provider,
    );
    if (pendingProvider !== undefined) {
      config.agent_provider = pendingProvider;
    }
    if (Object.keys(config).length === 0) return true;

    setSaving(true);
    setRuntimeError(null);
    setServerFieldErrors({});
    try {
      const response = await fetch("/api/agent-config", {
        body: JSON.stringify({
          config,
          workspaceId: data.workspace.id,
        } satisfies BatchUpsertAgentConfigRequest),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as
        | BatchUpsertAgentConfigErrorResponse
        | BatchUpsertAgentConfigResponse
        | null;
      if (!response.ok || !body || !("entries" in body) || !Array.isArray(body.entries)) {
        if (response.status === 400 && body && "fieldErrors" in body) {
          setServerFieldErrors(body.fieldErrors ?? {});
        }
        setRuntimeError(workspaceActionError(response.status, body) ?? SAVE_FAILED);
        return false;
      }

      setDrafts((current) => {
        const next = { ...current };
        for (const entry of body.entries) {
          if (!ALLOWED_AGENT_CONFIG_KEYS.includes(entry.key as AgentConfigKey)) continue;
          const key = entry.key as AgentConfigKey;
          next[key] = agentConfigValueToDraft(key, entry.value);
        }
        return next;
      });
      onDataChange((current) => updateAgentConfigInData(current, body.entries));
      return true;
    } catch {
      setRuntimeError(SAVE_FAILED);
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby={providerHeadingId}>
        <h3 className="text-base font-semibold" id={providerHeadingId}>
          Choose your coding agent
        </h3>
        <fieldset
          aria-describedby={providerError ? `${providerHeadingId}-error` : undefined}
          aria-labelledby={providerHeadingId}
          className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2"
          disabled={fieldsDisabled}
        >
          {AGENT_PROVIDER_DISPLAY_ORDER.map((provider) => (
            <ProviderCard
              checked={selectedDraftProvider === provider}
              key={provider}
              onSelect={() => handleFieldChange("agent_provider", provider)}
              provider={provider}
            />
          ))}
        </fieldset>
        {providerError ? (
          <p
            className="mt-1.5 text-xs leading-5 text-danger"
            id={`${providerHeadingId}-error`}
            role="alert"
          >
            {providerError}
          </p>
        ) : null}
      </section>

      <section
        aria-labelledby={accessHeadingId}
        data-sandbox-connection-href={sandboxConnectionHref}
      >
        <h3 className="text-base font-semibold" id={accessHeadingId}>
          Connect {AGENT_PROVIDER_LABELS[selectedProvider]}
        </h3>
        <ProviderAccessPanel
          initialClaudeCodeStatus={{
            checkedAt: data.setupHealth.claudeCodeConnection.checkedAt,
            connected: data.setupHealth.claudeCodeConnection.connected,
            updatedAt: data.setupHealth.claudeCodeConnection.updatedAt,
          }}
          initialCodexStatus={{
            accountEmail: data.setupHealth.codexConnection.accountEmail,
            checkedAt: data.setupHealth.codexConnection.checkedAt,
            connected: data.setupHealth.codexConnection.connected,
            credentialType: data.setupHealth.codexConnection.credentialType,
            expired: data.setupHealth.codexConnection.status === "expired",
            expiresAt: data.setupHealth.codexConnection.expiresAt,
            reconnectReason: data.setupHealth.codexConnection.reconnectReason,
            reconnectRequired: data.setupHealth.codexConnection.reconnectRequired,
            updatedAt: data.setupHealth.codexConnection.updatedAt,
          }}
          initialCursorStatus={
            data.setupHealth.cursorConnection
              ? {
                  accountEmail: data.setupHealth.cursorConnection.accountEmail,
                  checkedAt: data.setupHealth.cursorConnection.checkedAt,
                  connected: data.setupHealth.cursorConnection.connected,
                  expired: data.setupHealth.cursorConnection.status === "expired",
                  expiresAt: data.setupHealth.cursorConnection.expiresAt,
                  reconnectReason: data.setupHealth.cursorConnection.reconnectReason,
                  reconnectRequired: data.setupHealth.cursorConnection.reconnectRequired,
                  updatedAt: data.setupHealth.cursorConnection.updatedAt,
                }
              : undefined
          }
          initialOpenCodeStatus={{
            checkedAt: data.setupHealth.openCodeConnection.checkedAt,
            connected: data.setupHealth.openCodeConnection.connected,
            providers: data.setupHealth.openCodeConnection.providers,
            updatedAt: data.setupHealth.openCodeConnection.updatedAt,
          }}
          onClaudeCodeStatusChange={handleClaudeCodeStatusChange}
          onCodexStatusChange={handleCodexStatusChange}
          onCursorStatusChange={handleCursorStatusChange}
          onOpenCodeStatusChange={handleOpenCodeStatusChange}
          onOpenCodeDraftStateChange={setOpenCodeDraft}
          onSandboxConnectionSelect={() => onSelectStep("sandbox")}
          provider={selectedProvider}
          returnTo={`/w/${data.workspace.slug}/onboarding?step=runtime`}
          sandboxConnectionHref={sandboxConnectionHref}
          selectedModel={drafts.agent_model}
          sandboxConnectionReady={selectCodexAuthSandboxProvider(data.sandboxSettings) !== null}
          showHeading={false}
          variant="embedded"
          workspaceId={data.workspace.id}
        />
      </section>

      <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        {modelFieldStatuses.map((status) => (
          <div className="block space-y-1.5" key={status.field.configKey}>
            {status.field.configKey === "agent_model" ? (
              <RuntimeModelField
                key={selectedDraftProvider}
                disabled={fieldsDisabled}
                discoveredModels={selectedDraftProvider === "cursor" ? cursorModels : []}
                onChange={(value) => handleFieldChange("agent_model", value)}
                provider={selectedDraftProvider}
                savedModel={data.agentConfig.agent_model}
                value={status.draft}
              />
            ) : (
              <SelectField
                disabled={fieldsDisabled}
                label={status.field.label}
                onValueChange={(value) => handleFieldChange(status.field.configKey, value)}
                options={status.field.options ?? []}
                value={status.draft}
              />
            )}
            <FieldHint status={status} />
          </div>
        ))}
      </div>

      <Disclosure
        bodyClassName="pb-1 pt-2"
        className="border-t border-border pt-2"
        defaultOpen={advancedFieldStatuses.some((status) => status.validationError !== null)}
        summary="Concurrency, stall timeout and retries"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {advancedFieldStatuses.map((status) => (
            <div className="block space-y-1.5" key={status.field.configKey}>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted">{status.field.label}</span>
                <input
                  autoComplete="off"
                  {...ignorePasswordManagers}
                  aria-invalid={status.validationError ? true : undefined}
                  className="ui-input"
                  disabled={fieldsDisabled}
                  onChange={(event) =>
                    handleFieldChange(status.field.configKey, event.target.value)
                  }
                  placeholder={status.field.placeholder}
                  type="number"
                  value={status.draft}
                />
              </label>
              <FieldHint status={status} />
            </div>
          ))}
        </div>
      </Disclosure>

      <section aria-labelledby={checksHeadingId} className="space-y-1 border-t border-border pt-4">
        <h3 className="text-base font-semibold" id={checksHeadingId}>
          Agent checks
        </h3>
        <SetupCheckTable
          canManage={data.canManage}
          disabled={fieldsDisabled || pending}
          label="Agent checks"
          onOpenStep={onSelectStep}
          rows={checkRows}
        />
      </section>

      {runtimeError ? (
        <div
          className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
          ref={errorRef}
          role="alert"
        >
          {runtimeError}
        </div>
      ) : null}
    </div>
  );
}

function FieldHint({ status }: { status: FieldStatus }) {
  return status.validationError ? (
    <p className="text-xs leading-5 text-danger" role="alert">
      {status.validationError}
    </p>
  ) : (
    <p className="text-xs leading-5 text-muted">{status.field.description}</p>
  );
}

function ProviderCard({
  checked,
  onSelect,
  provider,
}: {
  checked: boolean;
  onSelect: () => void;
  provider: AgentProvider;
}) {
  const recommended = provider === NEW_WORKSPACE_AGENT_PROVIDER;
  const id = useId();
  return (
    <label className="block min-w-0 cursor-pointer has-[:disabled]:cursor-not-allowed">
      <input
        aria-describedby={`${id}-description`}
        aria-labelledby={recommended ? `${id}-name ${id}-recommended` : `${id}-name`}
        checked={checked}
        className="peer sr-only"
        name="agent-provider"
        onChange={onSelect}
        type="radio"
        value={provider}
      />
      <span
        className={cn(
          "block h-full rounded-content border p-3 transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-disabled:opacity-60",
          checked
            ? "border-accent bg-accent-soft"
            : "border-border bg-sheet hover:border-border-strong",
        )}
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <AgentProviderLogo provider={provider} />
          <span className="text-[13px] font-semibold text-foreground" id={`${id}-name`}>
            {AGENT_PROVIDER_LABELS[provider]}
          </span>
          {recommended ? (
            <span
              className="type-annotation rounded-full border border-accent/30 px-1.5 font-medium text-accent"
              id={`${id}-recommended`}
            >
              Recommended
            </span>
          ) : null}
        </span>
        <span className="mt-1 block text-xs leading-5 text-muted" id={`${id}-description`}>
          {AGENT_PROVIDER_CARD_DESCRIPTIONS[provider]}
        </span>
      </span>
    </label>
  );
}

function RuntimeModelField({
  disabled,
  discoveredModels,
  onChange,
  provider,
  savedModel,
  value,
}: {
  disabled: boolean;
  discoveredModels: SelectOption[];
  onChange: (value: string) => void;
  provider: AgentProvider;
  savedModel: unknown;
  value: string;
}) {
  const [custom, setCustom] = useState(false);
  const recommended = getRecommendedAgentModel(provider);
  const catalogOptions = agentModelCatalogEntries(provider).map(({ id, label }) =>
    id === recommended
      ? { label: `Recommended (currently ${id})`, value: id }
      : { label: `${label} · ${id}`, value: id },
  );
  // A saved model that left the catalog stays pickable by name, not as custom text.
  const savedOption =
    typeof savedModel === "string" &&
    modelMatchesProvider(provider, savedModel) &&
    !catalogOptions.some((option) => option.value === savedModel)
      ? [{ label: `Saved · ${savedModel}`, value: savedModel }]
      : [];
  const listedOptions = [...catalogOptions, ...savedOption];
  const discoveredOptions = discoveredModels.filter(
    (option) => !listedOptions.some((listedOption) => listedOption.value === option.value),
  );
  const options = [...listedOptions, ...discoveredOptions];
  // A model chosen from the OpenRouter list below shows as itself, not as custom text.
  const openRouterCatalog = usesOpenRouterCatalog(provider);
  const pickedOption =
    openRouterCatalog && value && !options.some((option) => option.value === value)
      ? [{ label: `OpenRouter · ${value}`, value }]
      : [];
  const showCustom =
    custom || (!pickedOption.length && !options.some((option) => option.value === value));
  return (
    <div className="space-y-2">
      <SelectField
        disabled={disabled}
        label="Model"
        onValueChange={(next) => {
          setCustom(next === "__custom");
          if (next !== "__custom") onChange(next);
        }}
        options={[...options, ...pickedOption, { label: "Custom model", value: "__custom" }]}
        value={showCustom ? "__custom" : value}
      />
      {showCustom ? (
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted">Custom model</span>
          <input
            autoComplete="off"
            {...ignorePasswordManagers}
            className="ui-input"
            disabled={disabled}
            name="agent-model"
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            type="text"
            value={value}
          />
        </label>
      ) : null}
      <ModelCatalogWarning provider={provider} value={value} />
      {openRouterCatalog ? (
        <Disclosure summary="Browse all OpenRouter models">
          <ModelCatalogPicker
            provider={provider}
            value={value}
            disabled={disabled}
            showCurated={false}
            showWarning={false}
            onChange={(next) => {
              setCustom(false);
              onChange(next);
            }}
          />
        </Disclosure>
      ) : null}
    </div>
  );
}
