"use client";

import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import type {
  AgentConfigEntry,
  AgentConfigFieldErrors,
  BatchUpsertAgentConfigErrorResponse,
  BatchUpsertAgentConfigRequest,
  BatchUpsertAgentConfigResponse,
} from "@/app/api/agent-config/route";
import {
  AGENT_CONFIG_VISIBLE_FIELDS,
  AGENT_EFFORT_EMPTY_OPTION,
  AGENT_EFFORT_SELECT_OPTIONS,
  AGENT_PROVIDER_SELECT_OPTIONS,
} from "@/components/shared/agent-provider-options";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { SelectField, type SelectOption } from "@/components/ui/select";
import type { AgentConfigMap } from "@/features/settings/data";
import {
  FactorySettingsFormConflict,
  useFactorySettingsForm,
} from "@/features/settings/factory-settings";
import type { CursorConnectionStatus } from "@/features/settings/cursor-connection-panel";
import { useReportUnsavedEdits } from "@/features/settings/unsaved-edits-navigation";
import {
  ModelCatalogPicker,
  ModelCatalogWarning,
  usesOpenRouterCatalog,
} from "@/features/settings/model-catalog-picker";
import type { FlashMessage } from "@/features/settings/settings-types";
import { Section } from "@/features/settings/settings-ui";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import {
  type AgentConfigKey,
  type AgentProvider,
  AGENT_CONFIG_LIMITS,
  RECOMMENDED_AGENT_CONFIG_DEFAULTS,
  STALL_TIMEOUT_MINUTE_LIMITS,
  UNSET_AGENT_PROVIDER_FALLBACK,
  agentProviderSupportsEffort,
  getRecommendedAgentModel,
  normalizeAgentProviderName,
} from "@/lib/agent-config/contracts";
import {
  agentConfigValueToDraft,
  applyAgentConfigDraftChange,
  draftFollowsRecommendedModel,
  parseAgentConfigDraft,
  pendingAgentProviderPersistValue,
} from "@/lib/agent-config/drafts";
import {
  factorySettingsAgentSchema,
  type FactorySettingsSnapshot,
} from "@/lib/factory-definitions/settings-contracts";
import { discoverCursorModels } from "@/lib/cursor/client";
import { personalSettingsPath } from "@/lib/routes";

type AgentConfigSectionProps = {
  anchorId?: string;
  canManage: boolean;
  defaultFactoryName?: string;
  extraContent?: ReactNode;
  initialAgentConfig: AgentConfigMap;
  initialCursorStatus?: CursorConnectionStatus;
  onAgentConfigSaved?: (entries: AgentConfigEntry[]) => void;
  onCursorStatusChange?: (status: CursorConnectionStatus) => void;
  setFlashMessage: (message: FlashMessage) => void;
  title?: string;
  workspaceId: string;
  workspaceSlug: string;
};

type FieldType = "number" | "select" | "text";

type FieldDescriptor = {
  configKey: AgentConfigKey;
  description: string;
  emptyOption?: SelectOption;
  label: string;
  options?: readonly SelectOption[];
  placeholder?: string;
  type: FieldType;
};

function AgentConfigField({
  description,
  disabled,
  draft,
  emptyOption,
  error,
  label,
  onChange,
  options,
  placeholder,
  trailing,
  type,
}: {
  description: string;
  disabled: boolean;
  draft: string;
  emptyOption?: SelectOption;
  error: string | null;
  label: string;
  onChange: (next: string) => void;
  options?: readonly SelectOption[];
  placeholder?: string;
  trailing?: React.ReactNode;
  type: FieldType;
}) {
  return (
    <div className="space-y-1.5">
      {type === "select" && options ? (
        <SelectField
          disabled={disabled}
          emptyOption={emptyOption}
          label={label}
          onValueChange={onChange}
          options={options}
          value={draft}
        />
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-foreground">{label}</span>
            {trailing}
          </div>
          <input
            aria-label={label}
            autoComplete="off"
            className="ui-input"
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
            type={type === "number" ? "number" : "text"}
            value={draft}
          />
        </>
      )}
      {error ? (
        <p className="text-xs leading-5 text-danger" role="alert">
          {error}
        </p>
      ) : (
        <p className="text-xs leading-5 text-muted">{description}</p>
      )}
    </div>
  );
}

function draftAgentConfig(agent: FactorySettingsSnapshot["agent"]): AgentConfigMap {
  return {
    agent_provider: agent.provider,
    agent_model: agent.model,
    agent_effort: agent.effort,
    stall_timeout_ms: agent.stallTimeoutMs,
    max_retries: agent.maxRetries,
  };
}

function toDrafts(config: AgentConfigMap): Record<AgentConfigKey, string> {
  return {
    agent_provider: agentConfigValueToDraft("agent_provider", config.agent_provider),
    agent_model: agentConfigValueToDraft("agent_model", config.agent_model),
    agent_effort: agentConfigValueToDraft("agent_effort", config.agent_effort),
    concurrency_limit: agentConfigValueToDraft("concurrency_limit", config.concurrency_limit),
    stall_timeout_ms: agentConfigValueToDraft("stall_timeout_ms", config.stall_timeout_ms),
    max_retries: agentConfigValueToDraft("max_retries", config.max_retries),
  };
}

/** "Claude Code · claude-opus-5-5", from the saved (not drafted) runtime. */
function savedRuntimeSummary(config: AgentConfigMap) {
  const saved = toDrafts(config);
  const provider = normalizeAgentProviderName(saved.agent_provider);
  const label = AGENT_PROVIDER_SELECT_OPTIONS.find(({ value }) => value === provider)?.label;
  return [label, saved.agent_model.trim()].filter(Boolean).join(" · ") || undefined;
}

export function AgentConfigSection({
  anchorId = "coding-agent",
  canManage,
  defaultFactoryName,
  extraContent,
  initialAgentConfig,
  initialCursorStatus,
  onAgentConfigSaved,
  onCursorStatusChange,
  setFlashMessage,
  title = "Coding agent",
  workspaceId,
  workspaceSlug,
}: AgentConfigSectionProps) {
  const { blocked, revision, stale } = useFactorySettingsForm("agent");
  const baselineAgent = revision?.snapshot.agent;
  const baselineAgentKey = baselineAgent ? JSON.stringify(baselineAgent) : null;
  const [previousBaselineKey, setPreviousBaselineKey] = useState(baselineAgentKey);
  const [agentConfig, setAgentConfig] = useState<AgentConfigMap>(() =>
    baselineAgent ? draftAgentConfig(baselineAgent) : initialAgentConfig,
  );
  const [drafts, setDrafts] = useState(() => toDrafts(agentConfig));
  const [isSaving, setIsSaving] = useState(false);
  const saveInFlightRef = useRef(false);
  const [serverFieldErrors, setServerFieldErrors] = useState<AgentConfigFieldErrors>({});
  const [cursorModels, setCursorModels] = useState<SelectOption[]>([]);
  const [cursorConnected, setCursorConnected] = useState(initialCursorStatus?.connected ?? false);

  if (previousBaselineKey !== baselineAgentKey) {
    const next = baselineAgent ? draftAgentConfig(baselineAgent) : initialAgentConfig;
    setPreviousBaselineKey(baselineAgentKey);
    setAgentConfig(next);
    setDrafts(toDrafts(next));
    setServerFieldErrors({});
  }

  const selectedAgentProvider: AgentProvider =
    normalizeAgentProviderName(drafts.agent_provider) ?? UNSET_AGENT_PROVIDER_FALLBACK;

  useEffect(() => {
    if (selectedAgentProvider !== "cursor" || !cursorConnected) return;
    const controller = new AbortController();
    void discoverCursorModels(controller.signal)
      .then(({ connectionStatus, models }) => {
        setCursorModels(models);
        if (connectionStatus) {
          setCursorConnected(connectionStatus.connected);
          onCursorStatusChange?.(connectionStatus);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [cursorConnected, onCursorStatusChange, selectedAgentProvider]);

  const fields: FieldDescriptor[] = useMemo(() => {
    const allFields: FieldDescriptor[] = [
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
        placeholder: getRecommendedAgentModel(selectedAgentProvider),
        options:
          selectedAgentProvider === "cursor" && cursorModels.length > 0 ? cursorModels : undefined,
        type: selectedAgentProvider === "cursor" && cursorModels.length > 0 ? "select" : "text",
      },
      {
        configKey: "agent_effort",
        description: AGENT_CONFIG_VISIBLE_FIELDS.agent_effort.description,
        emptyOption: AGENT_EFFORT_EMPTY_OPTION,
        label: AGENT_CONFIG_VISIBLE_FIELDS.agent_effort.label,
        options: AGENT_EFFORT_SELECT_OPTIONS,
        type: "select",
      },
      {
        configKey: "stall_timeout_ms",
        description: `Time in minutes before a run with no activity is considered stalled (${STALL_TIMEOUT_MINUTE_LIMITS.min}–${STALL_TIMEOUT_MINUTE_LIMITS.max} minutes).`,
        label: "Stall timeout (minutes)",
        placeholder: agentConfigValueToDraft(
          "stall_timeout_ms",
          RECOMMENDED_AGENT_CONFIG_DEFAULTS.stall_timeout_ms,
        ),
        type: "number",
      },
      {
        configKey: "max_retries",
        description: `Maximum automatic retries for failed agent runs (${AGENT_CONFIG_LIMITS.max_retries.min}–${AGENT_CONFIG_LIMITS.max_retries.max}).`,
        label: "Max retries",
        placeholder: "3",
        type: "number",
      },
    ];

    return allFields.filter(
      (field) =>
        field.configKey !== "agent_effort" || agentProviderSupportsEffort(selectedAgentProvider),
    );
  }, [cursorModels, selectedAgentProvider]);

  const fieldStatuses = fields.map((field) => {
    const draft = drafts[field.configKey];
    const currentValue = agentConfigValueToDraft(field.configKey, agentConfig[field.configKey]);
    // A provider switch fills in that provider's recommended model; with no
    // saved model that is not an edit, so it is never saved and never pinned.
    const followsRecommendation =
      field.configKey === "agent_model" &&
      draftFollowsRecommendedModel(agentConfig.agent_model, draft, selectedAgentProvider);
    const isDirty = !followsRecommendation && draft !== currentValue;
    const draftIsEmpty = draft.trim() === "";
    const clearDraftEffort = revision && field.configKey === "agent_effort" && draftIsEmpty;
    const validation = clearDraftEffort
      ? { ok: true as const, value: null }
      : draftIsEmpty
        ? null
        : parseAgentConfigDraft(field.configKey, field.type, draft);
    const validationError =
      (isDirty && draftIsEmpty && !clearDraftEffort
        ? `${field.label} is required.`
        : validation && !validation.ok
          ? validation.error
          : null) ??
      serverFieldErrors[field.configKey] ??
      null;
    return { field, draft, isDirty, validation, validationError };
  });
  const hasErrors = fieldStatuses.some((status) => status.validationError !== null);
  const dirtyFields = fieldStatuses.filter((status) => status.isDirty);
  const saveableFields = dirtyFields.filter((status) => status.validation?.ok === true);
  const editorBusy = isSaving || Boolean(revision?.busy);
  useReportUnsavedEdits(canManage && dirtyFields.length > 0, canManage && isSaving);
  const canSave = !editorBusy && saveableFields.length > 0 && !hasErrors;

  function handleFieldChange(key: AgentConfigKey, next: string) {
    const updated = applyAgentConfigDraftChange(drafts, key, next);
    setDrafts(updated);
    if (revision) {
      revision.setDirty(JSON.stringify(updated) !== JSON.stringify(toDrafts(agentConfig)));
    }
    setServerFieldErrors((current) => {
      if (!current[key]) return current;
      const nextErrors = { ...current };
      delete nextErrors[key];
      return nextErrors;
    });
  }

  function discardDraft() {
    setDrafts(toDrafts(agentConfig));
    setServerFieldErrors({});
    revision?.setDirty(false);
  }

  async function handleSaveAll() {
    if (saveInFlightRef.current || !canSave) return;
    saveInFlightRef.current = true;
    setIsSaving(true);
    setServerFieldErrors({});

    const config: BatchUpsertAgentConfigRequest["config"] = {};
    for (const status of saveableFields) {
      if (status.validation?.ok) {
        config[status.field.configKey] = status.validation.value;
      }
    }
    const pendingProvider = pendingAgentProviderPersistValue(
      agentConfig.agent_provider,
      drafts.agent_provider,
    );
    if (pendingProvider !== undefined) {
      config.agent_provider = pendingProvider;
    }

    try {
      if (revision) {
        const merged = { ...agentConfig, ...config };
        const agent = factorySettingsAgentSchema.safeParse({
          provider: merged.agent_provider,
          model: merged.agent_model,
          effort: agentProviderSupportsEffort(selectedAgentProvider) ? merged.agent_effort : null,
          stallTimeoutMs: merged.stall_timeout_ms,
          maxRetries: merged.max_retries,
        });
        if (!agent.success) {
          setFlashMessage({ kind: "error", text: "Check the agent settings before saving." });
          return;
        }
        const saved = await revision.save({ kind: "agent", agent: agent.data });
        const accepted = draftAgentConfig(saved.agent);
        setAgentConfig(accepted);
        setDrafts(toDrafts(accepted));
        revision.setDirty(false);
        setFlashMessage({
          kind: "success",
          text: "Runtime saved to draft. Publish it to use these settings for new sessions.",
        });
        return;
      }

      const response = await fetch("/api/agent-config", {
        body: JSON.stringify({ config, workspaceId } satisfies BatchUpsertAgentConfigRequest),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const payload = (await response.json().catch(() => null)) as
        | BatchUpsertAgentConfigErrorResponse
        | BatchUpsertAgentConfigResponse
        | null;
      if (!response.ok || !payload || !("entries" in payload) || !Array.isArray(payload.entries)) {
        if (response.status === 400 && payload && "fieldErrors" in payload) {
          setServerFieldErrors(payload.fieldErrors ?? {});
        }
        setFlashMessage({
          kind: "error",
          text:
            workspaceActionError(response.status, payload) ??
            "Couldn’t save runtime settings. Check your settings, then try again.",
        });
        return;
      }

      setAgentConfig((current) => {
        const next = { ...current };
        for (const entry of payload.entries) {
          next[entry.key] = entry.value;
        }
        return next;
      });
      setDrafts((current) => {
        const next = { ...current };
        for (const entry of payload.entries) {
          next[entry.key] = agentConfigValueToDraft(entry.key, entry.value);
        }
        return next;
      });
      onAgentConfigSaved?.(payload.entries);
      setFlashMessage({
        kind: "success",
        text: "Workspace runtime settings saved.",
      });
    } catch (error) {
      setFlashMessage({
        kind: "error",
        text:
          revision && error instanceof Error
            ? error.message
            : "Couldn’t confirm the runtime save. Reload and check before trying again.",
      });
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }

  return (
    <Section
      actions={
        <ButtonLink
          className="ui-button min-h-10 border-transparent bg-transparent text-muted underline underline-offset-4 hover:text-foreground"
          href={personalSettingsPath(workspaceSlug, "provider-access", {
            provider: selectedAgentProvider,
          })}
        >
          Manage my provider access
        </ButtonLink>
      }
      anchorId={anchorId}
      disclosure={{
        attention: dirtyFields.length ? "Unsaved changes" : undefined,
        open: dirtyFields.length > 0 || hasErrors,
        summary: savedRuntimeSummary(agentConfig),
      }}
      tagline={
        <>
          {revision
            ? canManage
              ? `${defaultFactoryName ?? "Default factory"} draft. Publish it to change how new sessions run.`
              : `Published runtime for ${defaultFactoryName ?? "the default factory"}.`
            : blocked
              ? "Factory runtime settings aren’t available yet."
              : "Live workspace defaults for new sessions."}{" "}
          Member-run factories use the provider access of the person who starts each session; add
          yours with Manage my provider access. Service-run factories, which automations need, use
          the service credentials set in Runtime &amp; Releases.
        </>
      }
      title={title}
    >
      <div className="space-y-4">
        <div
          className={
            canManage && !blocked
              ? "space-y-5 rounded-content border border-border bg-sheet p-3 sm:p-4"
              : "space-y-4"
          }
        >
          {canManage && !blocked ? (
            <>
              {stale && revision ? (
                <FactorySettingsFormConflict discard={discardDraft} section="agent" />
              ) : null}
              <div className="grid min-w-0 gap-x-5 gap-y-4 md:grid-cols-2">
                {fieldStatuses.map((status) => (
                  <AgentConfigField
                    key={status.field.configKey}
                    description={status.field.description}
                    disabled={editorBusy}
                    draft={status.draft}
                    emptyOption={status.field.emptyOption}
                    error={status.validationError}
                    label={status.field.label}
                    onChange={(next) => handleFieldChange(status.field.configKey, next)}
                    options={status.field.options}
                    placeholder={status.field.placeholder}
                    type={status.field.type}
                  />
                ))}
              </div>
              <ModelCatalogWarning provider={selectedAgentProvider} value={drafts.agent_model} />
              {usesOpenRouterCatalog(selectedAgentProvider) ? (
                <Disclosure summary="Choose from the model catalog">
                  <ModelCatalogPicker
                    provider={selectedAgentProvider}
                    value={drafts.agent_model}
                    disabled={editorBusy}
                    showWarning={false}
                    onChange={(model) => handleFieldChange("agent_model", model)}
                  />
                </Disclosure>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                {dirtyFields.length ? (
                  <p className="text-xs text-muted">
                    {`${dirtyFields.length} unsaved change${dirtyFields.length === 1 ? "" : "s"}.`}
                  </p>
                ) : null}
                <div className="ml-auto flex flex-wrap gap-2">
                  {dirtyFields.length && !stale ? (
                    <Button
                      className="ui-button"
                      disabled={editorBusy}
                      onClick={discardDraft}
                      type="button"
                    >
                      Discard changes
                    </Button>
                  ) : null}
                  <Button
                    className="ui-button-primary"
                    disabled={!canSave}
                    onClick={() => void handleSaveAll()}
                    type="button"
                  >
                    <ActionButtonLabel
                      idle={revision ? "Save to draft" : "Save runtime settings"}
                      pending={isSaving}
                      pendingLabel="Saving…"
                    />
                  </Button>
                </div>
              </div>
            </>
          ) : !canManage ? (
            <p className="type-secondary text-muted">
              Workspace owners and admins can change the agent runtime.
            </p>
          ) : null}
        </div>
        {extraContent}
      </div>
    </Section>
  );
}
