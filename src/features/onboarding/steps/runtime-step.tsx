"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import type {
  AgentConfigFieldErrors,
  ApplyAgentConfigDefaultsResponse,
  BatchUpsertAgentConfigErrorResponse,
  BatchUpsertAgentConfigRequest,
  BatchUpsertAgentConfigResponse,
} from "@/app/api/agent-config/route";
import {
  AGENT_CONFIG_VISIBLE_FIELDS,
  AGENT_EFFORT_SELECT_OPTIONS,
  AGENT_PROVIDER_SELECT_OPTIONS,
} from "@/components/shared/agent-provider-options";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { PlusIcon } from "@/components/shared/icons/plus-icon";
import { XIcon } from "@/components/shared/icons/x-icon";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { ignorePasswordManagers } from "@/components/ui/password-manager";
import { SelectField, type SelectOption } from "@/components/ui/select";
import { Status } from "@/components/ui/status";
import { Tooltip } from "@/components/ui/tooltip";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import {
  buildRuntimeReadiness,
  resolveAgentConfigValue,
  withSavedAgentConfigKeys,
  type AgentConfigMap,
  type RuntimeReadiness,
} from "@/features/onboarding/runtime-readiness";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { useReportStepDraft } from "@/features/onboarding/use-report-step-draft";
import type { ClaudeCodeConnectionStatus } from "@/features/settings/claude-code-connection-panel";
import type { CodexConnectionStatus } from "@/features/settings/codex-connection-panel";
import type { CursorConnectionStatus } from "@/features/settings/cursor-connection-panel";
import type { OpenCodeConnectionStatus } from "@/features/settings/opencode-connection-panel";
import { ProviderAccessPanel } from "@/features/settings/provider-access-panel";
import { upsertSecretPreview } from "@/features/settings/secret-previews";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import {
  type AgentConfigKey,
  AGENT_CONFIG_LIMITS,
  ALLOWED_AGENT_CONFIG_KEYS,
  RECOMMENDED_AGENT_CONFIG_DEFAULTS,
  STALL_TIMEOUT_MINUTE_LIMITS,
  UNSET_AGENT_PROVIDER_FALLBACK,
  agentProviderSupportsEffort,
  getRecommendedAgentConfigDefault,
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
import type {
  UpsertWorkspaceSecretResponse,
  WorkspaceSecretPreview,
} from "@/lib/secrets/contracts";
import { LINEAR_API_KEY_NAME, normalizeWorkspaceSecretKey } from "@/lib/secrets/keys";

import { runtimeStepActionState } from "./action-states";
import type { OnboardingStepDraftState, OnboardingStepProps } from "./types";

type FieldType = "number" | "select" | "text";

type FieldDescriptor = {
  configKey: AgentConfigKey;
  description: string;
  label: string;
  options?: readonly SelectOption[];
  placeholder?: string;
  type: FieldType;
};

type NewSecretDraftRow = {
  id: string;
  key: string;
  value: string;
};

function SecretValueInput({
  ariaLabel,
  disabled,
  onChange,
  value,
}: {
  ariaLabel: string;
  disabled: boolean;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <input
      aria-label={ariaLabel}
      autoComplete="off"
      className="ui-input h-10 min-w-0 flex-1 font-mono text-[13px]"
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={false}
      type="password"
      value={value}
    />
  );
}

function secretPreviewLabel(secret: WorkspaceSecretPreview | undefined) {
  if (!secret) {
    return "Not saved";
  }

  return "Stored";
}

function repositoryVariableKeys(
  envSuggestions: readonly string[],
  workspaceSecrets: readonly WorkspaceSecretPreview[],
) {
  const keys = new Set<string>();
  const rows: string[] = [];
  const addKey = (rawKey: string) => {
    const key = normalizeWorkspaceSecretKey(rawKey);
    if (!key || key === LINEAR_API_KEY_NAME || keys.has(key)) {
      return;
    }
    keys.add(key);
    rows.push(key);
  };

  for (const key of envSuggestions) {
    addKey(key);
  }
  for (const secret of workspaceSecrets) {
    addKey(secret.key);
  }

  return rows;
}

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

function updateSecretInData(
  currentData: WorkspaceOnboardingData,
  secret: UpsertWorkspaceSecretResponse["secret"],
): WorkspaceOnboardingData {
  const workspaceSecrets = upsertSecretPreview(currentData.workspaceSecrets, secret);
  const configuredKeys = [...new Set(workspaceSecrets.map((item) => item.key))].sort();

  return {
    ...currentData,
    setupHealth: {
      ...currentData.setupHealth,
      workspaceSecrets: {
        configuredKeys,
      },
    },
    workspaceSecrets,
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
    options: AGENT_PROVIDER_SELECT_OPTIONS,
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

const setupDisclosureSummary =
  "flex min-h-12 cursor-pointer list-none flex-wrap items-center gap-x-2 rounded-content py-2 text-[13px] font-semibold hover:bg-control-hover [&::-webkit-details-marker]:hidden";

function RuntimeRequirementList({
  requirements,
}: {
  requirements: RuntimeReadiness["requirements"];
}) {
  return (
    <div className="divide-y divide-border">
      {requirements.map((requirement) => (
        <div className="flex items-start justify-between gap-3 py-2" key={requirement.id}>
          <div className="min-w-0">
            <p className="text-xs font-medium text-foreground">{requirement.label}</p>
            <p className="mt-0.5 text-xs leading-5 text-muted">{requirement.detail}</p>
          </div>
          <Status
            label={requirement.passed ? "Ready" : "Blocked"}
            value={requirement.passed ? "healthy" : "blocked"}
          />
        </div>
      ))}
    </div>
  );
}

export default function RuntimeStep({
  data,
  isSaving,
  onDataChange,
  onDraftStateChange,
  onRuntimeStateChange,
  onSelectStep,
  onStepActionStateChange,
}: OnboardingStepProps) {
  const [drafts, setDrafts] = useState<AgentConfigDrafts>(() =>
    buildAgentConfigDrafts(data.agentConfig),
  );
  const [secretValueDrafts, setSecretValueDrafts] = useState<Record<string, string>>({});
  const [newSecretRows, setNewSecretRows] = useState<NewSecretDraftRow[]>([]);
  const [runtimeMessage, setRuntimeMessage] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [serverFieldErrors, setServerFieldErrors] = useState<AgentConfigFieldErrors>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [openCodeDraft, setOpenCodeDraft] = useState<OnboardingStepDraftState | null>(null);
  const nextNewSecretRowId = useRef(1);
  const agentSettingsRef = useRef<HTMLDetailsElement>(null);
  const secretNameErrorId = useId();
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
  const fieldStatuses = fields.map((field) => {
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
  const providerFieldStatuses = fieldStatuses.filter(
    (status) =>
      status.field.configKey === "agent_provider" ||
      status.field.configKey === "agent_model" ||
      status.field.configKey === "agent_effort",
  );
  const executionFieldStatuses = fieldStatuses.filter(
    (status) =>
      status.field.configKey !== "agent_provider" &&
      status.field.configKey !== "agent_model" &&
      status.field.configKey !== "agent_effort",
  );
  const hasInvalidDrafts = fieldStatuses.some((status) => status.validationError !== null);
  const hasUnsavedDrafts = fieldStatuses.some((status) => status.isDirty);
  const draftConfig = useMemo(() => draftValueToConfigMap(drafts, fields), [drafts, fields]);
  const readiness = useMemo(() => runtimeReadinessFromData(data, draftConfig), [data, draftConfig]);
  const readinessSignature = JSON.stringify({
    canComplete: readiness.canComplete,
    invalidConfig: readiness.invalidConfig,
    requirements: readiness.requirements.map((requirement) => [
      requirement.id,
      requirement.passed,
      requirement.detail,
    ]),
  });
  const selectedProvider = readiness.provider;
  const defaultsProvider = runtimeReadinessFromData(data).provider;
  const sandboxConnectionHref = "#sandbox";
  const defaultDraftForKey = (key: AgentConfigKey) =>
    agentConfigValueToDraft(key, getRecommendedAgentConfigDefault(key, defaultsProvider));
  const envSuggestions = data.github.primaryProfile?.envKeySuggestions ?? [];
  const secretByKey = new Map(
    data.workspaceSecrets.map((secret) => [normalizeWorkspaceSecretKey(secret.key), secret]),
  );
  const repositoryVariables = repositoryVariableKeys(envSuggestions, data.workspaceSecrets);
  const repositoryConfigDrafts = [
    ...repositoryVariables
      .map((key) => ({ key, value: secretValueDrafts[key] ?? "" }))
      .filter((draft) => Boolean(draft.value.trim())),
    ...newSecretRows.map(({ key, value }) => ({ key: normalizeWorkspaceSecretKey(key), value })),
  ];
  const hasLinearKeyDraft = repositoryConfigDrafts.some(({ key }) => key === LINEAR_API_KEY_NAME);
  const hasPartialSecretDraft = repositoryConfigDrafts.some(
    ({ key, value }) => Boolean(key) !== Boolean(value.trim()),
  );
  const repositoryConfigEntries = repositoryConfigDrafts.filter(
    ({ key, value }) => Boolean(key) && Boolean(value.trim()),
  );
  const visibleConfigKeys = new Set(fields.map((field) => field.configKey));
  // "Save recommended defaults" never pins agent_model: an unset model follows
  // the model catalog's recommendation.
  const missingDefaultKeys = ALLOWED_AGENT_CONFIG_KEYS.filter(
    (key) =>
      key !== "agent_model" &&
      visibleConfigKeys.has(key) &&
      data.agentConfig[key] === undefined &&
      drafts[key] === defaultDraftForKey(key),
  );
  const canSaveConfig =
    data.canManage &&
    !isSaving &&
    busyAction === null &&
    !hasInvalidDrafts &&
    fieldStatuses.some((status) => status.isDirty);
  const canApplyDefaults =
    data.canManage && !isSaving && busyAction === null && missingDefaultKeys.length > 0;
  const canSaveRepositoryConfig =
    data.canManage &&
    !isSaving &&
    busyAction === null &&
    !hasLinearKeyDraft &&
    !hasPartialSecretDraft &&
    repositoryConfigEntries.length > 0;

  useEffect(() => {
    onRuntimeStateChange({ hasInvalidDrafts, hasUnsavedDrafts, readiness });
  }, [hasInvalidDrafts, hasUnsavedDrafts, onRuntimeStateChange, readiness, readinessSignature]);

  useEffect(() => {
    if (hasInvalidDrafts && agentSettingsRef.current) agentSettingsRef.current.open = true;
  }, [hasInvalidDrafts]);

  const hasRepositoryDrafts =
    Object.values(secretValueDrafts).some(Boolean) ||
    newSecretRows.some((row) => Boolean(row.key || row.value));
  const dirty =
    hasUnsavedDrafts ||
    hasRepositoryDrafts ||
    ((selectedProvider === "opencode" || selectedProvider === "pi") &&
      openCodeDraft?.dirty === true);
  const pending =
    busyAction !== null ||
    ((selectedProvider === "opencode" || selectedProvider === "pi") &&
      openCodeDraft?.pending === true);
  useReportStepDraft(onDraftStateChange, { dirty, pending });
  useReportStepActionState(
    onStepActionStateChange,
    runtimeStepActionState(data, {
      canComplete: readiness.canComplete,
      hasInvalidDrafts,
      hasUnsavedDrafts,
    }),
  );

  function handleFieldChange(key: AgentConfigKey, next: string) {
    setDrafts((current) => applyAgentConfigDraftChange(current, key, next));
    setServerFieldErrors((current) => {
      if (!current[key]) return current;
      const nextErrors = { ...current };
      delete nextErrors[key];
      return nextErrors;
    });
  }

  async function handleSaveConfig() {
    if (!canSaveConfig) return;
    setBusyAction("config");
    setRuntimeError(null);
    setRuntimeMessage(null);
    setServerFieldErrors({});

    const fallback = "Couldn’t save agent settings. Your edits are still here.";
    try {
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
      if (Object.keys(config).length === 0) {
        // Nothing differs from the saved settings: show the saved values.
        setDrafts(buildAgentConfigDrafts(data.agentConfig));
        setRuntimeMessage("Agent settings saved.");
        return;
      }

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
        setRuntimeError(workspaceActionError(response.status, body) ?? fallback);
        return;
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
      setRuntimeMessage("Agent settings saved.");
    } catch {
      setRuntimeError(fallback);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleApplyDefaults() {
    if (!canApplyDefaults) return;
    setBusyAction("defaults");
    setRuntimeError(null);
    setRuntimeMessage(null);

    const fallback = "Couldn’t save recommended defaults. Try again.";
    try {
      const response = await fetch("/api/agent-config", {
        body: JSON.stringify({
          skipKeys: ALLOWED_AGENT_CONFIG_KEYS.filter(
            (key) => data.agentConfig[key] === undefined && drafts[key] !== defaultDraftForKey(key),
          ),
          workspaceId: data.workspace.id,
        }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      });
      const body = (await response.json().catch(() => null)) as
        | (ApplyAgentConfigDefaultsResponse & { error?: string })
        | null;
      if (!response.ok || !Array.isArray(body?.applied)) {
        setRuntimeError(workspaceActionError(response.status, body) ?? fallback);
        return;
      }
      onDataChange((current) => updateAgentConfigInData(current, body.applied));
      setRuntimeMessage(
        body.applied.length
          ? `Applied ${body.applied.length} recommended default${body.applied.length === 1 ? "" : "s"}.`
          : "No defaults were saved.",
      );
    } catch {
      setRuntimeError(fallback);
    } finally {
      setBusyAction(null);
    }
  }

  function handleSecretDraftChange(key: string, value: string) {
    setSecretValueDrafts((current) => ({ ...current, [key]: value }));
  }

  function handleAddNewSecretRow() {
    const rowId = `new-secret-${nextNewSecretRowId.current}`;
    nextNewSecretRowId.current += 1;
    setNewSecretRows((current) => [...current, { id: rowId, key: "", value: "" }]);
  }

  function handleNewSecretRowChange(
    id: string,
    field: keyof Pick<NewSecretDraftRow, "key" | "value">,
    value: string,
  ) {
    setNewSecretRows((current) =>
      current.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
  }

  function handleRemoveNewSecretRow(id: string) {
    setNewSecretRows((current) => current.filter((row) => row.id !== id));
  }

  async function handleSaveRepositoryConfig() {
    if (!canSaveRepositoryConfig) return;

    setRuntimeMessage(null);
    if (
      new Set(repositoryConfigEntries.map(({ key }) => key)).size !== repositoryConfigEntries.length
    ) {
      setRuntimeError("Use each variable name once. Review the duplicate names before saving.");
      return;
    }

    setBusyAction("repository-config");
    setRuntimeError(null);
    let savedCount = 0;
    let failure: string | null = null;
    const unconfirmed =
      "Couldn’t confirm the last save. Check Workspace secrets before retrying the remaining rows.";
    try {
      for (const { key, value } of repositoryConfigEntries) {
        const response = await fetch("/api/secrets", {
          body: JSON.stringify({ key, value, workspaceId: data.workspace.id }),
          headers: { "content-type": "application/json" },
          method: "POST",
        });
        const body = (await response
          .json()
          .catch(() => null)) as UpsertWorkspaceSecretResponse | null;
        if (!response.ok || body?.secret?.key !== key) {
          failure =
            response.ok || response.status >= 500
              ? unconfirmed
              : (workspaceActionError(response.status, body) ??
                "Review the remaining rows and try again.");
          break;
        }
        savedCount++;
        onDataChange((current) => updateSecretInData(current, body.secret));
        setSecretValueDrafts((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
        setNewSecretRows((current) =>
          current.filter(
            (row) => normalizeWorkspaceSecretKey(row.key) !== key || !row.value.trim(),
          ),
        );
      }
    } catch {
      failure = unconfirmed;
    } finally {
      setBusyAction(null);
    }
    if (failure) {
      setRuntimeError(
        `Saved ${savedCount} of ${repositoryConfigEntries.length} variables. ${failure}`,
      );
    } else {
      setRuntimeMessage(`Saved ${savedCount} environment variable${savedCount === 1 ? "" : "s"}.`);
    }
  }

  return (
    <div className="space-y-5">
      {runtimeError ? (
        <div
          className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
          role="alert"
        >
          {runtimeError}
        </div>
      ) : null}
      {runtimeMessage ? (
        <div
          className="rounded-content border border-success/20 bg-success-soft px-3 py-2 text-[13px] text-success"
          role="status"
        >
          {runtimeMessage}
        </div>
      ) : null}

      <div data-sandbox-connection-href={sandboxConnectionHref}>
        <h3 className="text-base font-semibold">Agent access</h3>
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
      </div>

      <div>
        <details className="group min-w-0 border-t border-border" ref={agentSettingsRef}>
          <summary className={setupDisclosureSummary}>
            <ChevronDownIcon className="shrink-0 -rotate-90 text-muted group-open:rotate-0" />
            <span className="mr-auto">Agent settings</span>
            {hasUnsavedDrafts ? (
              <span className="text-xs font-normal text-muted">Unsaved changes</span>
            ) : (
              <code className="type-code text-muted [overflow-wrap:anywhere]" translate="no">
                {readiness.model}
              </code>
            )}
          </summary>
          <div className="pb-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className="mt-1 text-xs leading-5 text-muted">
                  Blank settings use Wallie’s recommended defaults.
                </p>
              </div>
              <button
                className="ui-button"
                disabled={!canApplyDefaults}
                onClick={() => void handleApplyDefaults()}
                type="button"
              >
                {busyAction === "defaults" ? "Saving…" : "Save recommended defaults"}
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {providerFieldStatuses.map((status) => (
                <div className="block space-y-1.5" key={status.field.configKey}>
                  {status.field.configKey === "agent_model" ? (
                    <RuntimeModelField
                      key={selectedDraftProvider}
                      disabled={!data.canManage || busyAction !== null || isSaving}
                      discoveredModels={selectedDraftProvider === "cursor" ? cursorModels : []}
                      onChange={(value) => handleFieldChange("agent_model", value)}
                      provider={selectedDraftProvider}
                      savedModel={data.agentConfig.agent_model}
                      value={status.draft}
                    />
                  ) : status.field.type === "select" && status.field.options ? (
                    <SelectField
                      disabled={!data.canManage || busyAction !== null || isSaving}
                      label={status.field.label}
                      onValueChange={(value) => handleFieldChange(status.field.configKey, value)}
                      options={status.field.options}
                      value={status.draft}
                    />
                  ) : (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-muted">{status.field.label}</span>
                      <input
                        autoComplete="off"
                        className="ui-input"
                        disabled={!data.canManage || busyAction !== null || isSaving}
                        onChange={(event) =>
                          handleFieldChange(status.field.configKey, event.target.value)
                        }
                        placeholder={status.field.placeholder}
                        type={status.field.type === "number" ? "number" : "text"}
                        value={status.draft}
                      />
                    </label>
                  )}
                  {status.validationError ? (
                    <p className="text-xs leading-5 text-danger" role="alert">
                      {status.validationError}
                    </p>
                  ) : (
                    <p className="text-xs leading-5 text-muted">{status.field.description}</p>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {executionFieldStatuses.map((status) => (
                <div className="block space-y-1.5" key={status.field.configKey}>
                  {status.field.type === "select" && status.field.options ? (
                    <SelectField
                      disabled={!data.canManage || busyAction !== null || isSaving}
                      label={status.field.label}
                      onValueChange={(value) => handleFieldChange(status.field.configKey, value)}
                      options={status.field.options}
                      value={status.draft}
                    />
                  ) : (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-muted">{status.field.label}</span>
                      <input
                        autoComplete="off"
                        className="ui-input"
                        disabled={!data.canManage || busyAction !== null || isSaving}
                        onChange={(event) =>
                          handleFieldChange(status.field.configKey, event.target.value)
                        }
                        placeholder={status.field.placeholder}
                        type={status.field.type === "number" ? "number" : "text"}
                        value={status.draft}
                      />
                    </label>
                  )}
                  {status.validationError ? (
                    <p className="text-xs leading-5 text-danger" role="alert">
                      {status.validationError}
                    </p>
                  ) : (
                    <p className="text-xs leading-5 text-muted">{status.field.description}</p>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="min-w-0 text-xs leading-5 text-muted">
                {hasUnsavedDrafts ? "Save your agent settings before continuing." : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  className="ui-button-primary"
                  disabled={!canSaveConfig}
                  onClick={() => void handleSaveConfig()}
                  type="button"
                >
                  <ActionButtonLabel
                    idle="Save agent settings"
                    pending={busyAction === "config"}
                    pendingLabel="Saving…"
                  />
                </button>
              </div>
            </div>
          </div>
        </details>

        <details className="group min-w-0 border-t border-border">
          <summary className={setupDisclosureSummary}>
            <ChevronDownIcon className="shrink-0 -rotate-90 text-muted group-open:rotate-0" />
            <span className="mr-auto min-w-0 [overflow-wrap:anywhere]">
              Repository environment variables
            </span>
            {hasRepositoryDrafts ? (
              <span className="text-xs font-normal text-muted">Unsaved changes</span>
            ) : repositoryVariables.length ? (
              <span className="text-xs font-normal text-muted">{repositoryVariables.length}</span>
            ) : null}
          </summary>
          <div className="pb-3">
            <div className="border-b border-border py-2">
              <p className="mt-1 text-xs leading-5 text-muted">
                Values are saved as workspace secrets.
              </p>
            </div>

            {repositoryVariables.length === 0 ? (
              <p className="type-secondary py-3 text-muted">
                No variables detected. Add one if your repository needs it.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {repositoryVariables.map((key) => {
                  const secret = secretByKey.get(key);
                  const draftValue = secretValueDrafts[key] ?? "";
                  return (
                    <div className="space-y-2 py-3" key={key}>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <code className="break-all font-mono text-[13px] font-medium text-foreground">
                          {key}
                        </code>
                        <Status
                          label={secret ? secretPreviewLabel(secret) : "Not set"}
                          value={secret ? "healthy" : "not_started"}
                        />
                      </div>

                      <SecretValueInput
                        ariaLabel={`Value for ${key}`}
                        disabled={busyAction !== null}
                        onChange={(value) => handleSecretDraftChange(key, value)}
                        value={draftValue}
                      />
                    </div>
                  );
                })}
              </div>
            )}

            {newSecretRows.length > 0 ? (
              <div className="divide-y divide-border border-t border-border">
                {newSecretRows.map((row) => (
                  <div className="space-y-2 py-3" key={row.id}>
                    <div className="flex min-w-0 items-center gap-2">
                      <input
                        {...(normalizeWorkspaceSecretKey(row.key) === LINEAR_API_KEY_NAME && {
                          "aria-describedby": secretNameErrorId,
                          "aria-invalid": true,
                        })}
                        aria-label="New variable name"
                        autoCapitalize="characters"
                        autoComplete="off"
                        {...ignorePasswordManagers}
                        className="ui-input h-10 min-w-0 flex-1 font-mono text-[13px]"
                        disabled={busyAction !== null}
                        onChange={(event) =>
                          handleNewSecretRowChange(row.id, "key", event.target.value)
                        }
                        placeholder="SECRET_KEY"
                        spellCheck={false}
                        value={row.key}
                      />
                      <Tooltip content="Remove row">
                        <button
                          aria-label="Remove variable row"
                          className="ui-button h-10 w-10 shrink-0 !px-0 !py-0"
                          disabled={busyAction !== null}
                          onClick={() => handleRemoveNewSecretRow(row.id)}
                          type="button"
                        >
                          <XIcon className="h-4 w-4" />
                        </button>
                      </Tooltip>
                    </div>
                    <SecretValueInput
                      ariaLabel="New variable value"
                      disabled={busyAction !== null}
                      onChange={(value) => handleNewSecretRowChange(row.id, "value", value)}
                      value={row.value}
                    />
                  </div>
                ))}
              </div>
            ) : null}

            {hasLinearKeyDraft ? (
              <div className="space-y-2 border-t border-border py-3">
                <p className="text-[13px] text-danger" id={secretNameErrorId} role="alert">
                  {LINEAR_API_KEY_NAME} is managed in the Linear step. Change or remove any rows
                  with this name to save the other variables.
                </p>
                <button
                  className="ui-button"
                  disabled={isSaving || pending}
                  onClick={() => onSelectStep("linear")}
                  type="button"
                >
                  Go to Linear setup
                </button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3">
              <button
                className="ui-button min-h-11 gap-1.5"
                disabled={busyAction !== null}
                onClick={handleAddNewSecretRow}
                type="button"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                Add variable
              </button>
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                {hasPartialSecretDraft && !hasLinearKeyDraft ? (
                  <span className="text-xs text-muted">
                    Enter a name and value for each new variable.
                  </span>
                ) : null}
                <button
                  className="ui-button-primary min-h-11"
                  disabled={!canSaveRepositoryConfig}
                  onClick={() => void handleSaveRepositoryConfig()}
                  type="button"
                >
                  <ActionButtonLabel
                    idle="Save variables"
                    pending={busyAction === "repository-config"}
                    pendingLabel="Saving…"
                  />
                </button>
              </div>
            </div>
          </div>
        </details>
      </div>

      <section aria-labelledby="onboarding-agent-checks" className="border-t border-border pt-3">
        <h3 className="text-base font-semibold" id="onboarding-agent-checks">
          Agent checks
        </h3>
        <RuntimeRequirementList requirements={readiness.requirements} />
      </section>
    </div>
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
  const options = [
    ...listedOptions,
    ...discoveredModels.filter(
      (option) => !listedOptions.some((listedOption) => listedOption.value === option.value),
    ),
  ];
  const showCustom = custom || !options.some((option) => option.value === value);
  return (
    <div className="space-y-2">
      <SelectField
        disabled={disabled}
        label="Model"
        onValueChange={(next) => {
          setCustom(next === "__custom");
          if (next !== "__custom") onChange(next);
        }}
        options={[...options, { label: "Custom model", value: "__custom" }]}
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
    </div>
  );
}
