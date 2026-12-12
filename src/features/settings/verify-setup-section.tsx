"use client";

import Link from "next/link";
import type { Dispatch, SetStateAction } from "react";

import { Status, configurationStatusFromTone } from "@/components/ui/status";
import {
  buildVerifyChecklist,
  capabilityCheckMatchesCurrentSetup,
} from "@/features/onboarding/runtime-readiness";
import { quietConnectionAction } from "@/features/settings/connection-evidence";
import { FactorySettingsHandoff, useFactorySettings } from "@/features/settings/factory-settings";
import { PersonalSettingsLink } from "@/features/settings/personal-settings-navigation";
import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";
import type { SettingsPageData } from "@/features/settings/data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { normalizeAgentProviderName } from "@/lib/agent-config/contracts";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import {
  personalSettingsPath,
  workspaceConnectorsPath,
  workspaceFactoryDefinitionPath,
} from "@/lib/routes";

type VerifySetupSectionProps = {
  data: SettingsPageData;
  defaultFactoryId?: string;
  defaultFactoryName?: string;
  pipelineRecoveryHref?: string;
  setData: Dispatch<SetStateAction<SettingsPageData>>;
  setFlashMessage: (message: FlashMessage) => void;
};

const stepAnchor: Record<Exclude<WorkspaceOnboardingStep, "pipeline">, string> = {
  github: "github",
  linear: "linear",
  repository: "repository",
  runtime: "runtime",
  sandbox: "sandbox",
  verify: "verify",
};

const stepLabel: Record<Exclude<WorkspaceOnboardingStep, "pipeline">, string> = {
  github: "GitHub",
  linear: "Linear",
  repository: "Repository",
  runtime: "Agent runtime",
  sandbox: "Sandbox",
  verify: "Verify setup",
};

/** The checklist item about the viewer's own credentials, which Settings → Provider access checks. */
const PERSONAL_CHECK_ID = "provider-credentials";

const sandboxLabel = { daytona: "Daytona", e2b: "E2B", vercel: "Vercel Sandbox" } as const;

function ReadinessChecks({
  connectorsHref,
  items,
  pipelineRecoveryHref,
}: {
  connectorsHref: string;
  items: ReturnType<typeof buildVerifyChecklist>;
  pipelineRecoveryHref?: string;
}) {
  return (
    <ul className="divide-y divide-border border-y border-border">
      {items.map((item) => (
        <li
          className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:justify-between"
          key={item.id}
        >
          <div className="min-w-0">
            <p className="type-secondary font-medium text-foreground">
              {item.id === "linear"
                ? "Linear API key and session routing"
                : item.id === "sandbox"
                  ? "Workspace sandbox capability"
                  : item.label}
            </p>
            <p className="mt-0.5 break-words text-xs leading-5 text-muted">{item.detail}</p>
            {item.id === "linear" ? (
              <Link
                className="mt-1 inline-block text-xs font-medium text-accent underline"
                href={connectorsHref}
              >
                Factory connectors
              </Link>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <Status
              label={item.statusLabel ?? (item.passed ? "Ready" : "Blocked")}
              value={configurationStatusFromTone(
                item.statusTone ?? (item.passed ? "success" : "warning"),
              )}
            />
            {!item.passed && item.step !== "verify" ? (
              item.step === "pipeline" ? (
                // The pipeline is edited in Runtime & Releases, which only owners and admins open.
                pipelineRecoveryHref ? (
                  <Link className={quietConnectionAction} href={pipelineRecoveryHref}>
                    Open Default pipeline setup
                  </Link>
                ) : null
              ) : (
                <a className={quietConnectionAction} href={`#${stepAnchor[item.step]}`}>
                  {`Open ${stepLabel[item.step]} settings`}
                </a>
              )
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function VerifySetupSection({
  data,
  defaultFactoryId,
  defaultFactoryName,
  pipelineRecoveryHref,
  setData,
  setFlashMessage,
}: VerifySetupSectionProps) {
  const settings = useFactorySettings();
  const snapshot = settings?.snapshot;
  const definition = data.canManage && snapshot ? (snapshot.draft ?? snapshot.published) : null;
  const capabilityHref =
    definition && snapshot && defaultFactoryId
      ? `${workspaceFactoryDefinitionPath(data.workspace.slug, {
          factory: defaultFactoryId,
          ...(snapshot.draft ? { draft: definition.id } : { revision: definition.id }),
          capabilityRepository: snapshot.repositoryId,
        })}#capability-check`
      : undefined;
  const loading = data.canManage && settings?.phase === "loading";
  const unavailable = data.canManage && (settings?.phase === "error" || Boolean(settings?.error));
  // Workspace readiness only: the viewer's own provider access is checked in Settings →
  // Provider access, and a factory's sandbox check lives in its Runtime & Releases.
  const checklist = buildVerifyChecklist({
    agentConfig: data.agentConfig,
    health: data.setupHealth,
    mode: "settings",
    onboarding: data.onboarding,
  }).filter((item) => item.id !== PERSONAL_CHECK_ID);
  const needsAttention = checklist.filter((item) => !item.passed);
  const passing = checklist.filter((item) => item.passed);
  const configuredProvider = data.agentConfig.agent_provider;
  const provider = normalizeAgentProviderName(
    typeof configuredProvider === "string" ? configuredProvider : undefined,
  );
  const connectorsHref = workspaceConnectorsPath(data.workspace.slug, {
    factory: defaultFactoryId,
  });
  const providerAccessHref = personalSettingsPath(data.workspace.slug, "provider-access", {
    provider: provider ?? undefined,
  });
  const preferredRepositoryId =
    data.setupHealth.primaryRepositoryProfile.repositoryId ??
    data.setupHealth.selectedRepository.repositoryId;
  const factoryRepository =
    definition && snapshot
      ? data.github.repositories.find((item) => item.id === snapshot.repositoryId)?.fullName
      : undefined;

  return (
    <Section
      anchorId="verify"
      disclosure={{
        attention: needsAttention.length
          ? `${needsAttention.length} ${needsAttention.length === 1 ? "needs" : "need"} attention`
          : undefined,
        summary: `${passing.length} passing ${passing.length === 1 ? "check" : "checks"}`,
      }}
      title="Verify setup"
    >
      <div className="space-y-8">
        <div className="rounded-content border border-border bg-sheet p-3 sm:p-4">
          <div className="mb-4 min-w-0">
            <h3 className={settingsSubheadingClass}>
              {definition
                ? snapshot?.draft
                  ? "Factory draft sandbox check"
                  : "Published factory sandbox check"
                : loading || unavailable
                  ? "Sandbox check"
                  : "Workspace sandbox check"}
            </h3>
            <p className="mt-1 text-xs leading-5 text-muted">
              {definition && snapshot
                ? `${defaultFactoryName ?? "Default factory"} · ${factoryRepository ?? "Factory repository unavailable"} · ${sandboxLabel[snapshot.sandboxProvider]}. This check does not update workspace readiness.`
                : !loading && !unavailable
                  ? data.canManage
                    ? "Run the check against the selected repository to update workspace readiness."
                    : "A workspace owner or admin can run this check."
                  : null}
            </p>
          </div>
          {definition ? (
            <FactorySettingsHandoff href={capabilityHref}>
              Open Factory sandbox check
            </FactorySettingsHandoff>
          ) : loading ? (
            <p className="type-secondary text-muted" role="status">
              Loading factory configuration…
            </p>
          ) : unavailable ? (
            <p className="type-secondary text-muted" role="status">
              <a className="underline" href="#factory-configuration">
                Reload factory configuration
              </a>{" "}
              to find the right sandbox check.
            </p>
          ) : (
            <SandboxCapabilitySection
              canManage={data.canManage}
              initialCheck={data.setupHealth.latestSandboxCapabilityCheck}
              matchesCurrentSetup={(check) =>
                capabilityCheckMatchesCurrentSetup({
                  ...data.setupHealth,
                  latestSandboxCapabilityCheck: check,
                  primaryRepositoryProfile: {
                    ...data.setupHealth.primaryRepositoryProfile,
                    repositoryId: check.githubRepositoryId,
                  },
                })
              }
              onCheckChange={(check) =>
                setData((current) => ({
                  ...current,
                  latestSandboxCapabilityCheck: check,
                  setupHealth: {
                    ...current.setupHealth,
                    latestSandboxCapabilityCheck: check,
                  },
                }))
              }
              preferredRepositoryId={preferredRepositoryId}
              repositories={data.github.repositories}
              sandboxConnected={data.setupHealth.sandboxConnection.connected}
              setFlashMessage={setFlashMessage}
              workspaceId={data.workspace.id}
            />
          )}
        </div>
        <div className="space-y-3">
          <div>
            <h3 className={settingsSubheadingClass}>Workspace readiness</h3>
            {/* A div: the personal link may add its own blocked-navigation paragraph. */}
            <div className="type-secondary mt-1 max-w-[64ch] text-muted">
              These checks use workspace defaults. Your own agent credentials are checked in{" "}
              <PersonalSettingsLink
                className="text-accent underline underline-offset-2"
                href={providerAccessHref}
              >
                Settings → Provider access
              </PersonalSettingsLink>
              .
            </div>
          </div>
          {needsAttention.length ? (
            <ReadinessChecks
              connectorsHref={connectorsHref}
              items={needsAttention}
              pipelineRecoveryHref={pipelineRecoveryHref}
            />
          ) : (
            <Status label="Workspace checks passed" value="healthy" />
          )}
          {passing.length ? (
            <details className="type-secondary text-muted">
              <summary className="w-fit cursor-pointer rounded-content hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                Passing checks ({passing.length})
              </summary>
              <div className="mt-2">
                <ReadinessChecks connectorsHref={connectorsHref} items={passing} />
              </div>
            </details>
          ) : null}
        </div>
      </div>
    </Section>
  );
}
