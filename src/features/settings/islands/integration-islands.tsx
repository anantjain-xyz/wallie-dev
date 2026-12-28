"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import { linearNeedsReconnect } from "@/features/onboarding/runtime-readiness";
import type { SettingsPageData } from "@/features/settings/data";
import { AgentConfigSection } from "@/features/settings/agent-config-section";
import {
  FactoryDraftReviewHandoff,
  FactorySettingsHandoff,
  useFactorySettings,
} from "@/features/settings/factory-settings";
import { ExecutionPolicySection } from "@/features/settings/execution-policy-section";
import { FactoryPoliciesPointer } from "@/features/settings/factory-policies-pointer";
import { GitHubInstallSection } from "@/features/settings/github-install-section";
import { LinearConfigurationSection } from "@/features/settings/linear-configuration-section";
import { RepositoryAnalysisSection } from "@/features/settings/repository-analysis-section";
import { WorkspaceSecretsPanel } from "@/features/settings/secrets-section";
import { SandboxFactoryChecks } from "@/features/settings/sandbox-factory-checks";
import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";
import { useIslandFeedback } from "@/features/settings/islands/island-feedback";
import { Section } from "@/features/settings/settings-ui";
import {
  applySandboxSettingsToData,
  updateAgentConfigInSettingsData,
  updateCursorConnectionInSettingsData,
  updateGithubInSettingsData,
  updateSecretsInSettingsData,
} from "@/features/settings/settings-data-updates";
import {
  dispatchSettingsDataChanged,
  dispatchSettingsEvent,
  latestSettingsDataChange,
  registerSettingsDataReplayConsumer,
  replaySettingsDataChanges,
  SETTINGS_DATA_CHANGED,
  SETTINGS_GITHUB_CHANGED,
  SETTINGS_SECRETS_CHANGED,
  type GithubChangedDetail,
  type SecretsChangedDetail,
  type SettingsDataUpdate,
} from "@/features/settings/settings-island-events";
import type { FlashMessage } from "@/features/settings/settings-types";
import { workspaceFactoryDefinitionPath } from "@/lib/routes";

/** Tells the other sections about a saved change, and the router that its kept pages are old. */
function useSavedSettingsChange(workspaceId: string) {
  const router = useRouter();
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  return useCallback(
    (update: SettingsDataUpdate) => {
      // An answer after leaving is not kept for replay: the next visit loads newer data.
      if (left.current) dispatchSettingsEvent(SETTINGS_DATA_CHANGED, { update, workspaceId });
      else dispatchSettingsDataChanged(workspaceId, update);
      router.refresh();
    },
    [router, workspaceId],
  );
}

export function GithubIntegrationIsland({
  canManage,
  disconnectForm,
  github: initialGithub,
  initialFeedback,
  linkExistingForm,
  workspaceId,
}: {
  canManage: boolean;
  /** Rendered on the server so its markup and copy stay out of this bundle. */
  disconnectForm?: ReactNode;
  github: SettingsPageData["github"];
  /** The GitHub callback's return message, rendered on the server to keep its copy out of this bundle. */
  initialFeedback: FlashMessage | null;
  /** Server-rendered "Link it" picker for an installation used in another workspace. */
  linkExistingForm?: ReactNode;
  workspaceId: string;
}) {
  const [github, setGithub] = useState(initialGithub);
  const { feedback, setMessage } = useIslandFeedback(initialFeedback);
  const saved = useSavedSettingsChange(workspaceId);

  return (
    <GitHubInstallSection
      canManage={canManage}
      disconnectForm={disconnectForm}
      feedback={feedback}
      github={github}
      linkExistingForm={linkExistingForm}
      onGithubChange={(nextGithub) => {
        setGithub(nextGithub);
        const detail: GithubChangedDetail = { github: nextGithub, workspaceId };
        dispatchSettingsEvent(SETTINGS_GITHUB_CHANGED, detail);
        saved((current) => updateGithubInSettingsData(current, nextGithub));
      }}
      setFlashMessage={setMessage}
      workspaceId={workspaceId}
    />
  );
}

export function RepositoryIntegrationIsland({ initialData }: { initialData: SettingsPageData }) {
  const workspaceId = initialData.workspace.id;
  const [replayedThrough] = useState(latestSettingsDataChange);
  const [data, setData] = useState(() => replaySettingsDataChanges(initialData, "repository"));
  const { feedback, setMessage } = useIslandFeedback();
  const saved = useSavedSettingsChange(workspaceId);
  const updateData: Dispatch<SetStateAction<SettingsPageData>> = (update) => {
    setData(update);
    saved(update);
  };
  useEffect(() => {
    return registerSettingsDataReplayConsumer(workspaceId, "repository", replayedThrough, setData);
  }, [replayedThrough, workspaceId]);
  useEffect(() => {
    const handleGithubChange = (event: Event) => {
      const { detail } = event as CustomEvent<GithubChangedDetail>;
      if (detail.workspaceId !== workspaceId) return;
      setData((current) => updateGithubInSettingsData(current, detail.github));
    };
    window.addEventListener(SETTINGS_GITHUB_CHANGED, handleGithubChange);
    return () => window.removeEventListener(SETTINGS_GITHUB_CHANGED, handleGithubChange);
  }, [workspaceId]);
  return (
    <>
      {feedback}
      <RepositoryAnalysisSection data={data} setData={updateData} setFlashMessage={setMessage} />
    </>
  );
}

export function VercelIntegrationIsland({ initialData }: { initialData: SettingsPageData }) {
  const [data, setData] = useState(initialData);
  const workspaceId = data.workspace.id;
  const { feedback, setMessage } = useIslandFeedback();
  const saved = useSavedSettingsChange(workspaceId);
  return (
    <>
      {feedback}
      <SandboxProviderSection
        canManage={data.canManage}
        connectionChecks={(connection) => (
          <SandboxFactoryChecks
            {...connection}
            canManage={data.canManage}
            setFlashMessage={setMessage}
            workspaceId={workspaceId}
            workspaceSlug={data.workspace.slug}
          />
        )}
        onSettingsChange={(settings) => {
          setData((current) => applySandboxSettingsToData(current, settings));
          saved((current) => applySandboxSettingsToData(current, settings));
        }}
        setFlashMessage={setMessage}
        settings={data.sandboxSettings}
        workspaceId={workspaceId}
      />
    </>
  );
}

/** The workspace's secret previews, kept in step between the Linear and Workspace secrets sections. */
function useSharedSecrets(initialData: SettingsPageData) {
  const [secrets, setSecrets] = useState(initialData.workspaceSecrets);
  const broadcastSecrets = useRef(false);
  const router = useRouter();
  const updateSecrets: Dispatch<SetStateAction<SecretsChangedDetail>> = (update) => {
    broadcastSecrets.current = true;
    setSecrets(update);
    // Not in the effect below, which doesn’t run for an answer that arrives after leaving.
    router.refresh();
  };
  useEffect(() => {
    const handleSecretsChange = (event: Event) =>
      setSecrets((event as CustomEvent<SecretsChangedDetail>).detail);
    window.addEventListener(SETTINGS_SECRETS_CHANGED, handleSecretsChange);
    return () => window.removeEventListener(SETTINGS_SECRETS_CHANGED, handleSecretsChange);
  }, []);
  useEffect(() => {
    if (!broadcastSecrets.current) return;
    broadcastSecrets.current = false;
    dispatchSettingsEvent(SETTINGS_SECRETS_CHANGED, secrets);
    dispatchSettingsDataChanged(initialData.workspace.id, (current: SettingsPageData) =>
      updateSecretsInSettingsData(current, secrets),
    );
  }, [initialData.workspace.id, secrets]);
  return [secrets, updateSecrets] as const;
}

export function LinearIntegrationIsland({
  connectorsHref,
  initialData,
  stageRoutingHref,
}: {
  /** Where a stopped connector is reconnected; built on the server, like `stageRoutingHref`. */
  connectorsHref?: string;
  initialData: SettingsPageData;
  /** Where Linear stage routing is edited; built on the server to keep its routes out of this bundle. */
  stageRoutingHref?: string;
}) {
  const [routing, setRouting] = useState(initialData.linearRouting);
  const [secrets, updateSecrets] = useSharedSecrets(initialData);
  const router = useRouter();
  const linearSecret = secrets.find((secret) => secret.key === "LINEAR_API_KEY") ?? null;
  // Members get no secret previews, so only the loaded health tells them about the key.
  const { setupHealth } = initialData.canManage
    ? updateSecretsInSettingsData(initialData, secrets)
    : initialData;
  return (
    <LinearConfigurationSection
      canManage={initialData.canManage}
      connectorsHref={linearNeedsReconnect(setupHealth) ? connectorsHref : undefined}
      linearSecret={linearSecret}
      observedStatuses={initialData.linearStatuses}
      onRoutingSaved={(nextRouting) => {
        setRouting(nextRouting);
        // No other section shows routing, so only the router's kept pages are out of date.
        router.refresh();
      }}
      routing={routing}
      setSecrets={updateSecrets}
      stageRoutingHref={stageRoutingHref}
      workspaceId={initialData.workspace.id}
    />
  );
}

export function WorkspaceSecretsIntegrationIsland({
  initialData,
}: {
  initialData: SettingsPageData;
}) {
  const [secrets, updateSecrets] = useSharedSecrets(initialData);
  const { feedback, setMessage } = useIslandFeedback();

  return (
    <Section
      anchorId="workspace-secrets"
      disclosure={{
        summary: secrets.length
          ? `${secrets.length} ${secrets.length === 1 ? "secret" : "secrets"}`
          : "No workspace secrets yet",
      }}
      tagline="Encrypted environment variables for every run, plus keys for Linear, connector setup and factory secret bindings. This list shows previews only."
      title="Workspace secrets"
    >
      {feedback}
      <WorkspaceSecretsPanel
        canManage={initialData.canManage}
        secrets={secrets}
        setFlashMessage={setMessage}
        setSecrets={updateSecrets}
        workspaceId={initialData.workspace.id}
      />
    </Section>
  );
}

export function RuntimeIntegrationIsland({
  defaultFactoryId,
  defaultFactoryName,
  initialData,
}: {
  defaultFactoryId?: string;
  defaultFactoryName?: string;
  initialData: SettingsPageData;
}) {
  const factory = useFactorySettings();
  const workspaceSlug = initialData.workspace.slug;
  const saved = useSavedSettingsChange(initialData.workspace.id);
  const { feedback, setMessage } = useIslandFeedback();

  return (
    <>
      {feedback}
      <AgentConfigSection
        canManage={initialData.canManage}
        defaultFactoryName={defaultFactoryName}
        extraContent={
          <>
            {initialData.canManage && factory?.phase === "ready" ? (
              <div className="space-y-2">
                <p className="type-secondary text-muted">
                  Choose the Default factory’s sandbox provider in Runtime &amp; Releases. Manage
                  workspace connections in{" "}
                  <a className="underline" href="#sandbox">
                    Sandbox connections
                  </a>
                  .
                </p>
                <FactorySettingsHandoff
                  href={
                    defaultFactoryId
                      ? `${workspaceFactoryDefinitionPath(workspaceSlug, { factory: defaultFactoryId })}#definition-runtime`
                      : undefined
                  }
                >
                  Open Default runtime
                </FactorySettingsHandoff>
              </div>
            ) : null}
            <FactoryPoliciesPointer
              defaultFactoryId={defaultFactoryId}
              factoryName={defaultFactoryName}
              workspaceSlug={workspaceSlug}
            />
            <ExecutionPolicySection
              canManage={initialData.canManage}
              workspaceId={initialData.workspace.id}
            />
            {initialData.canManage && factory?.snapshot?.draft ? (
              <div>
                <FactoryDraftReviewHandoff
                  defaultFactoryId={defaultFactoryId}
                  workspaceSlug={workspaceSlug}
                />
              </div>
            ) : null}
          </>
        }
        initialAgentConfig={initialData.agentConfig}
        initialCursorConnected={initialData.setupHealth.cursorConnection?.connected}
        onAgentConfigSaved={(entries) =>
          saved((current) => updateAgentConfigInSettingsData(current, entries))
        }
        onCursorStatusChange={(status) =>
          dispatchSettingsDataChanged(initialData.workspace.id, (current: SettingsPageData) =>
            updateCursorConnectionInSettingsData(current, status),
          )
        }
        setFlashMessage={setMessage}
        workspaceId={initialData.workspace.id}
        workspaceSlug={initialData.workspace.slug}
      />
    </>
  );
}
