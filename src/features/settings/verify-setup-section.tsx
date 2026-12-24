"use client";

import Link from "next/link";
import type { Dispatch, SetStateAction } from "react";

import {
  SETUP_CHECK_STATUS_LABELS,
  SETUP_CHECK_STATUS_VALUES,
  SetupCheckTableBase,
  type SetupCheckTableBaseRow,
} from "@/components/shared/setup-check-table";
import { ButtonAnchor, ButtonLink } from "@/components/ui/button";
import {
  buildVerifyChecklist,
  capabilityCheckMatchesCurrentSetup,
  type VerifyChecklistItem,
} from "@/features/onboarding/runtime-readiness";
import {
  describeSetupCheckWaiting,
  SETUP_CHECK_LABELS,
  setupCheckStatus,
  setupCheckWaitingOn,
  type SetupCheckId,
} from "@/features/onboarding/setup-check-status";
import { FactorySettingsHandoff, useFactorySettings } from "@/features/settings/factory-settings";
import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";
import type { SettingsPageData } from "@/features/settings/data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { Section, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { normalizeAgentProviderName } from "@/lib/agent-config/contracts";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import { personalSettingsPath, workspaceFactoryDefinitionPath } from "@/lib/routes";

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

type ReadinessRow = SetupCheckTableBaseRow & {
  item: VerifyChecklistItem;
  waitingOn: SetupCheckId[];
};

/** Settings' rows use onboarding's Verify statuses, so both tables read the same for one workspace. */
function readinessRows(data: SettingsPageData, checklist: VerifyChecklistItem[]): ReadinessRow[] {
  return checklist.map((item) => {
    const waitingOn = setupCheckWaitingOn(item, checklist);
    const status = setupCheckStatus(item, data, waitingOn);
    return {
      description: item.detail,
      id: item.id,
      item,
      label: SETUP_CHECK_LABELS[item.id],
      status,
      statusLabel: SETUP_CHECK_STATUS_LABELS[status],
      statusValue: SETUP_CHECK_STATUS_VALUES[status],
      waitingOn,
    };
  });
}

function ReadinessNextStep({
  canManage,
  describedBy,
  pipelineRecoveryHref,
  row,
}: {
  canManage: boolean;
  describedBy: string;
  pipelineRecoveryHref?: string;
  row: ReadinessRow;
}) {
  if (row.status === "waiting") {
    return <span className="text-muted">{describeSetupCheckWaiting(row.waitingOn)}</span>;
  }
  const { step } = row.item;
  // The sandbox check runs from the box above the table.
  if (!canManage || (row.status !== "needs-action" && row.status !== "failed") || step === "verify")
    return null;
  const className = "ui-button whitespace-nowrap";
  if (step === "pipeline") {
    // The pipeline is edited in Runtime & Releases, which only owners and admins open.
    return pipelineRecoveryHref ? (
      <ButtonLink aria-describedby={describedBy} className={className} href={pipelineRecoveryHref}>
        Open Default pipeline setup
      </ButtonLink>
    ) : null;
  }
  return (
    <ButtonAnchor
      aria-describedby={describedBy}
      className={className}
      href={`#${stepAnchor[step]}`}
    >
      {`Open ${stepLabel[step]} settings`}
    </ButtonAnchor>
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
  const rows = readinessRows(data, checklist);
  const needsAttention = checklist.filter((item) => !item.passed);
  const passing = checklist.filter((item) => item.passed);
  const configuredProvider = data.agentConfig.agent_provider;
  const provider = normalizeAgentProviderName(
    typeof configuredProvider === "string" ? configuredProvider : undefined,
  );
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
        <div className="ui-sheet p-3 sm:p-4">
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
            <div className="type-secondary mt-1 max-w-[64ch] text-muted">
              These checks use workspace defaults. Your own agent credentials are checked in{" "}
              <Link className="text-accent underline underline-offset-2" href={providerAccessHref}>
                Settings → Provider access
              </Link>
              .
            </div>
          </div>
          <div className="ui-sheet px-4 py-1">
            <SetupCheckTableBase
              label="Workspace readiness checks"
              renderNextStep={(row, describedBy) => (
                <ReadinessNextStep
                  canManage={data.canManage}
                  describedBy={describedBy}
                  pipelineRecoveryHref={pipelineRecoveryHref}
                  row={row}
                />
              )}
              rows={rows}
            />
          </div>
        </div>
      </div>
    </Section>
  );
}
