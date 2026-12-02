import Link from "next/link";
import type { ReactNode } from "react";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { ContentSection, ListSheet } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type {
  FactoryOverviewData,
  FactoryOverviewPublishedRelease,
} from "@/features/factories/factory-overview-data";
import { OverviewLinkRow, OverviewSetupStep } from "@/features/factories/factory-overview-rows";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { releaseLabel } from "@/lib/factory-definitions/release-labels";
import {
  workspaceFactoryDefinitionPath,
  workspaceFactoryPath,
  workspaceSessionsPath,
  workspaceWorkflowDetailPath,
} from "@/lib/routes";

const sandboxLabels: Record<string, string> = {
  vercel: "Vercel Sandbox",
  e2b: "E2B",
  daytona: "Daytona",
};

/** Section copy for the sub-navigation groups that Overview writes out. */
const groupDescriptions: Record<string, string> = {
  execution: "What a session does and what starts it.",
  "building-blocks": "Reusable pieces that releases and workflows pin.",
  environment: "Where sessions run and what they are allowed to do.",
};

/**
 * Runtime & Releases anchors: the stages field, and the saved draft's tests in
 * the Test step. The editor scrolls to these once its data has loaded.
 */
const STAGES_ANCHOR = "#definition-field-stages";
const TEST_ANCHOR = "#candidate-tests";

/** Rows whose data only this factory's managers can load. */
const managerOnlyRows = new Set(["Workflows", "Automations", "Context", "Memory", "Access"]);

function plural(count: number, singular: string, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function capitalize(text: string) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function formatProvider(provider: string) {
  return provider in AGENT_PROVIDER_LABELS
    ? AGENT_PROVIDER_LABELS[provider as keyof typeof AGENT_PROVIDER_LABELS]
    : provider;
}

function stageList(names: readonly string[]) {
  return names.length ? names.join(" → ") : null;
}

type RowContent = { details: ReactNode[]; status?: ReactNode };

export function FactoryOverviewView({
  canManageDefinition,
  data,
  factories,
  factory,
  factorySelector,
  workspaceSlug,
}: {
  canManageDefinition: boolean;
  data: FactoryOverviewData;
  /** The factories the sub-navigation is built from; defaults to this factory alone. */
  factories?: readonly FactorySelectionOption[];
  factory: FactorySelectionOption;
  factorySelector?: ReactNode;
  workspaceSlug: string;
}) {
  const factoryQuery = { factory: factory.id };
  const runtimeHref = canManageDefinition
    ? workspaceFactoryDefinitionPath(workspaceSlug, factoryQuery)
    : undefined;
  const published = data.release.kind === "published" ? data.release.release : null;
  const unpublished = data.release.kind === "unpublished";
  const stages = stageList(data.defaultStageNames);
  const defaultStages = `the default stages${stages ? `, ${stages}` : ""}`;

  // The sections below are the Factory sub-navigation written out: the same
  // groups, labels, order and visibility, from the same function and inputs.
  // Someone who manages another factory sees manager tabs there, so they get
  // those rows here too, with a note when this factory's data is not theirs.
  const { groups } = getGroupedWorkspaceNavigation({
    canManageDefinition,
    factories: factories ?? [factory],
    pathname: workspaceFactoryPath(workspaceSlug),
    scope: { kind: "factory", factory },
    workspaceSlug,
  });
  const sections = groups.filter(({ id }) => id !== "overview");
  const showsManagerRows = sections.some(({ items }) =>
    items.some(({ label }) => managerOnlyRows.has(label)),
  );

  function workflowsRow(): RowContent {
    const workflows = data.workflows;
    if (!workflows) {
      return { details: ["Couldn’t load custom workflows. Open Workflows to try again."] };
    }
    let summary: string;
    if (workflows.total === 0 && !workflows.hasMore) {
      summary = unpublished
        ? `Sessions will run ${defaultStages}. Custom workflows can be edited after the first release.`
        : published
          ? `Sessions run ${defaultStages}. No custom workflows yet.`
          : "No custom workflows yet.";
    } else {
      const count = workflows.hasMore
        ? `more than ${workflows.total} custom workflows`
        : plural(workflows.total, "custom workflow");
      const split = workflows.hasMore
        ? ""
        : workflows.publishedCount === 0
          ? ", not published yet"
          : `: ${workflows.publishedCount} published, ${plural(workflows.total - workflows.publishedCount, "draft")}`;
      summary = published
        ? `The default stages plus ${count}${split}.`
        : `${capitalize(count)}${split}.${unpublished ? ` Until the first release, sessions run ${defaultStages}.` : ""}`;
    }
    const { blocked } = workflows;
    return {
      details: [
        summary,
        ...blocked.map((workflow) => (
          <>
            <Link
              className="relative font-medium text-foreground underline underline-offset-4"
              href={workspaceWorkflowDetailPath(workspaceSlug, workflow.workflowId, factoryQuery)}
              prefetch={false}
            >
              {workflow.displayName}
            </Link>{" "}
            {workflow.reason === "definition_changed"
              ? "can’t start sessions because the factory definition changed. Publish it again."
              : "can’t start sessions with the current factory setup."}
          </>
        )),
      ],
      status: blocked.length ? (
        <Status
          description="Published workflows that can no longer start sessions."
          label={`${workflows.hasMore ? "At least " : ""}${blocked.length} can’t start sessions`}
          value="needs_attention"
        />
      ) : undefined,
    };
  }

  function automationsRow(): RowContent {
    const automations = data.automations;
    if (!automations) {
      return { details: ["Couldn’t load automations. Open Automations to try again."] };
    }
    if (automations.total === 0 && !automations.hasMore) {
      return {
        details: [
          "Start sessions from Linear, GitHub or a schedule. None yet, so sessions start manually.",
        ],
      };
    }
    const prefix = automations.hasMore ? "At least " : "";
    const drafts = automations.total - automations.publishedCount;
    if (automations.publishedCount === 0) {
      return {
        details: [
          automations.hasMore
            ? `At least ${plural(drafts, "draft automation")}. Open Automations to see which are published.`
            : `${plural(drafts, "draft automation")}. None published, so sessions start manually.`,
        ],
      };
    }
    const published = `${prefix}${plural(automations.publishedCount, "published automation")}`;
    return {
      details: [drafts > 0 ? `${published} and ${plural(drafts, "draft")}.` : `${published}.`],
    };
  }

  function agentsRow(): RowContent {
    if (data.agentsCount === null) return { details: ["Couldn’t load agents."] };
    if (data.agentsCount === 0) {
      return {
        details: ["Reusable prompts and personas. None yet, so sessions use the factory default."],
      };
    }
    const pin = published
      ? published.pinnedImplementationAgent
        ? " The live release pins a custom agent."
        : " The live release uses the factory default."
      : "";
    return { details: [`${plural(data.agentsCount, "agent")}.${pin}`] };
  }

  function contextRow(): RowContent {
    if (data.contextCount === null) return { details: ["Couldn’t load context sources."] };
    if (data.contextCount === 0) {
      // A removed source can still be pinned by the live release.
      return {
        details: [
          published?.pinnedContextCount
            ? `No active sources. The live release still pins ${published.pinnedContextCount}.`
            : "Repository documents pinned into runs. No sources yet.",
        ],
      };
    }
    const pin = published ? ` The live release pins ${published.pinnedContextCount}.` : "";
    return { details: [`${plural(data.contextCount, "source")}.${pin}`] };
  }

  function memoryRow(): RowContent {
    const memory = data.memory;
    if (!memory) return { details: ["Couldn’t load memory notes."] };
    return {
      details: [
        memory.approvedCount === 0
          ? "Team notes learned across runs. None approved yet."
          : `${plural(memory.approvedCount, "approved note")}.`,
      ],
      status:
        memory.pendingReviewCount > 0 ? (
          <Status
            description="Memory notes are waiting for review."
            label={`${memory.pendingReviewCount} awaiting review`}
            value="awaiting_review"
          />
        ) : undefined,
    };
  }

  function scorersRow(): RowContent {
    if (data.scorersCount === null) return { details: ["Couldn’t load scorers."] };
    if (data.scorersCount === 0) {
      return { details: ["Rubrics that score run output. None yet, so runs are not scored."] };
    }
    const pin = published ? ` The live release pins ${published.pinnedScorersCount}.` : "";
    return { details: [`${plural(data.scorersCount, "scorer")}.${pin}`] };
  }

  function runtimeRow(): RowContent {
    if (published) {
      const draft =
        data.hasDraft === null
          ? " Couldn’t check for a saved draft."
          : data.hasDraft
            ? " A saved draft is waiting."
            : "";
      return {
        details: [
          `Edit the runtime, test it and publish releases. ${releaseLabel(published.activationNumber)} is live.${draft}`,
        ],
      };
    }
    if (unpublished) {
      return {
        details: [
          data.hasDraft === null
            ? "Repository, sandbox, model and stages. Nothing is published yet. Couldn’t check for a saved draft."
            : data.hasDraft
              ? "Repository, sandbox, model and stages. A draft is saved; nothing is published yet."
              : "Repository, sandbox, model and stages. No draft saved and nothing published yet.",
        ],
      };
    }
    return {
      details: ["Edit the runtime, test it and publish releases. Couldn’t load the live release."],
    };
  }

  function accessRow(): RowContent {
    if (data.activeGrantsCount === null) return { details: ["Couldn’t load execution grants."] };
    if (data.activeGrantsCount === 0) {
      // Who sessions run as comes from the release, not from the active count:
      // a release can pin a grant that was revoked later.
      if (published?.hasExecutionGrant) {
        return { details: ["No active execution grants. The live release pins a grant."] };
      }
      return {
        details: [
          published
            ? "Who sessions run as. No execution grants yet, so sessions run as the person who starts them."
            : unpublished
              ? "Who sessions run as. No execution grants yet, so sessions will run as the person who starts them."
              : "Who sessions run as. No active execution grants.",
        ],
      };
    }
    return { details: [`${plural(data.activeGrantsCount, "active execution grant")}.`] };
  }

  const rowsByLabel: Record<string, () => RowContent> = {
    Workflows: workflowsRow,
    Automations: automationsRow,
    Agents: agentsRow,
    Context: contextRow,
    Memory: memoryRow,
    Scorers: scorersRow,
    "Runtime & Releases": runtimeRow,
    Access: accessRow,
  };

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        description={`What is live in ${factory.name}, what is set up, and what to do next.`}
        title="Overview"
      />

      <div className="min-w-0 space-y-10">
        {unpublished ? (
          <SetupChecklist
            canManageDefinition={canManageDefinition}
            hasDraft={data.hasDraft}
            runtimeHref={runtimeHref}
            stages={stages}
          />
        ) : (
          <LiveRelease
            hasDraft={data.hasDraft}
            newSessionHref={workspaceSessionsPath(workspaceSlug, { ...factoryQuery, create: "1" })}
            release={published}
            runtimeHref={runtimeHref}
          />
        )}

        {sections.map((group) => (
          <ContentSection
            description={groupDescriptions[group.id]}
            headingId={`overview-${group.id}-h`}
            id={`overview-${group.id}`}
            key={group.id}
            title={group.label ?? group.id}
          >
            <ListSheet>
              {group.items.map((item) => {
                const content =
                  !factory.canManage && managerOnlyRows.has(item.label)
                    ? { details: ["Needs factory manager access to this factory."] }
                    : (rowsByLabel[item.label]?.() ?? { details: [] });
                return (
                  <OverviewLinkRow
                    details={content.details}
                    href={item.href}
                    key={item.label}
                    label={item.label}
                    status={content.status}
                  />
                );
              })}
            </ListSheet>
          </ContentSection>
        ))}

        {factory.canManage || showsManagerRows ? null : (
          <p className="type-secondary text-muted">
            Workflows, automations, context, memory and access are managed by factory managers.
          </p>
        )}
      </div>
    </PageContainer>
  );
}

/** While nothing is published: the three steps to the first session, one button on the current step. */
function SetupChecklist({
  canManageDefinition,
  hasDraft,
  runtimeHref,
  stages,
}: {
  canManageDefinition: boolean;
  /** `null` when the draft lookup failed. */
  hasDraft: boolean | null;
  runtimeHref?: string;
  stages: string | null;
}) {
  const unknownDraft = canManageDefinition && hasDraft === null;
  const unchecked = "Couldn’t check for a saved draft.";
  const waiting = "Waiting on a workspace owner or admin.";
  const configure = `Choose the repository, sandbox, model and stages, then save a draft.${stages ? ` Stages start as ${stages}.` : ""}`;
  const test = "Run the configuration test on the saved draft, then publish the first release.";
  return (
    <ContentSection
      actions={<Status label="Not published" value="not_started" />}
      description="Three steps to the first session. Everything further down is optional and can wait."
      headingId="overview-setup-h"
      id="overview-setup"
      title="Set up this factory"
    >
      <ol className="ui-sheet divide-y divide-border">
        <OverviewSetupStep
          action={
            runtimeHref && unknownDraft ? (
              <Link className="ui-button shrink-0" href={runtimeHref} prefetch={false}>
                Open Runtime &amp; Releases
              </Link>
            ) : runtimeHref && hasDraft === false ? (
              <Link className="ui-button-primary shrink-0" href={runtimeHref} prefetch={false}>
                Configure runtime
              </Link>
            ) : undefined
          }
          description={
            !canManageDefinition
              ? `${configure} ${waiting}`
              : unknownDraft
                ? `${configure} ${unchecked}`
                : configure
          }
          number={1}
          status={hasDraft ? <Status label="Draft saved" value="healthy" /> : undefined}
          title="Configure the runtime"
        />
        <OverviewSetupStep
          action={
            runtimeHref && hasDraft ? (
              <Link
                className="ui-button-primary shrink-0"
                href={`${runtimeHref}${TEST_ANCHOR}`}
                prefetch={false}
              >
                Test and publish
              </Link>
            ) : undefined
          }
          description={
            !canManageDefinition
              ? `${test} ${waiting}`
              : hasDraft
                ? test
                : `${test} Needs a saved draft.`
          }
          number={2}
          title="Test and publish"
        />
        <OverviewSetupStep
          description="Start one from New session. Needs a published release."
          number={3}
          title="Start a session"
        />
      </ol>
    </ContentSection>
  );
}

/** Once a release is live (or its status could not be loaded): what new sessions run. */
function LiveRelease({
  hasDraft,
  newSessionHref,
  release,
  runtimeHref,
}: {
  hasDraft: boolean | null;
  newSessionHref: string;
  /** Null when the release could not be loaded or verified. */
  release: FactoryOverviewPublishedRelease | null;
  runtimeHref?: string;
}) {
  return (
    <ContentSection
      description="What every new session in this factory starts with."
      headingId="overview-live-h"
      id="overview-live"
      title="Live release"
    >
      {release ? (
        <div className="ui-sheet min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 sm:p-5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {releaseLabel(release.activationNumber)}
                </span>
                <Status
                  description="New sessions in this factory use this release."
                  label="Live"
                  value="healthy"
                />
              </div>
              <p className="type-secondary max-w-[65ch] text-muted">
                New sessions use this release. Existing sessions keep the release they started with.
              </p>
              {hasDraft && runtimeHref ? (
                <p className="type-secondary max-w-[65ch] text-muted">
                  A saved draft is waiting.{" "}
                  <Link
                    className="text-accent underline underline-offset-2"
                    href={runtimeHref}
                    prefetch={false}
                  >
                    Review it in Runtime &amp; Releases
                  </Link>
                </p>
              ) : null}
            </div>
            <Link className="ui-button-primary shrink-0" href={newSessionHref} prefetch={false}>
              New session
            </Link>
          </div>
          <div className="border-t border-border px-4 pb-3 pt-2 sm:px-5">
            <dl className="ui-metadata-list">
              <Fact term="Stages">
                {stageList(release.stageNames) ?? "Not configured"}
                {runtimeHref ? (
                  <Link
                    className="ms-2 whitespace-nowrap text-accent underline underline-offset-2"
                    href={`${runtimeHref}${STAGES_ANCHOR}`}
                    prefetch={false}
                  >
                    Edit stages
                  </Link>
                ) : null}
              </Fact>
              <Fact term="Repository">{release.repositoryName ?? "Unavailable"}</Fact>
              <Fact term="Sandbox">
                {sandboxLabels[release.sandboxProvider] ?? release.sandboxProvider}
              </Fact>
              <Fact term="Model">
                {formatProvider(release.agentProvider)} · {release.agentModel}
              </Fact>
              <Fact term="Runs as">
                {release.hasExecutionGrant
                  ? "Service execution grant"
                  : "The person who starts the session"}
              </Fact>
              <Fact term="Skills and tools">
                {plural(release.pinnedSkillsCount, "skill")} ·{" "}
                {plural(release.pinnedMcpCount, "MCP tool")}
              </Fact>
            </dl>
          </div>
        </div>
      ) : (
        <div className="ui-sheet min-w-0 space-y-3 p-4 sm:p-5">
          <Status
            description="Couldn’t load or verify the live release."
            label="Status unavailable"
            value="needs_attention"
          />
          <p className="type-secondary max-w-[65ch] text-muted">
            {runtimeHref
              ? "Couldn’t load or verify the live release for this factory. Refresh this page or open Runtime & Releases before publishing changes."
              : "Couldn’t load or verify the live release for this factory. Refresh this page to try again."}
          </p>
          {runtimeHref ? (
            <Link className="ui-button" href={runtimeHref} prefetch={false}>
              Open Runtime &amp; Releases
            </Link>
          ) : null}
        </div>
      )}
    </ContentSection>
  );
}

function Fact({ children, term }: { children: ReactNode; term: string }) {
  return (
    <div className="ui-metadata-item">
      <dt className="ui-metadata-term">{term}</dt>
      <dd className="ui-metadata-value wrap-anywhere">{children}</dd>
    </div>
  );
}
