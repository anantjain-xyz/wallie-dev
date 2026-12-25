import Link from "next/link";
import type { ReactNode } from "react";

import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { ButtonLink } from "@/components/ui/button";
import { MetadataItem, MetadataList, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { ContentSection, ListSheet } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import { PhoneDisclosure } from "@/features/factory-overview/phone-disclosure";
import { FactoryEffectiveCredentials } from "@/features/factories/factory-effective-credentials";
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
import { cn } from "@/lib/utils";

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
const managerOnlyRows = new Set([
  "Workflows",
  "Automations",
  "Connectors",
  "Context",
  "Memory",
  "Access",
]);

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

/**
 * `details` and `status` are the row as desktop shows it. `brief` is the row's
 * state in a few words, and `alert` what needs attention, for the one-line
 * group summary phones show while a group is collapsed.
 */
type RowContent = { alert?: string; brief?: string; details: ReactNode[]; status?: ReactNode };

/** One line of state for a collapsed group: what needs attention first, then each row. */
function groupSummary(rows: readonly RowContent[]) {
  // A Set, so rows that read the same (e.g. "needs manager access") say it once.
  const parts = [
    ...new Set([
      ...rows.flatMap(({ alert }) => (alert ? [alert] : [])),
      ...rows.flatMap(({ brief }) => (brief ? [brief] : [])),
    ]),
  ];
  return parts.length ? capitalize(parts.join(" · ")) : null;
}

export function FactoryOverviewView({
  canManageDefinition,
  data,
  factories,
  factory,
  factorySelector,
  workspaceId,
  workspaceSlug,
}: {
  canManageDefinition: boolean;
  data: FactoryOverviewData;
  /** The factories the sub-navigation is built from; defaults to this factory alone. */
  factories?: readonly FactorySelectionOption[];
  factory: FactorySelectionOption;
  factorySelector?: ReactNode;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const factoryQuery = { factory: factory.id };
  const runtimeHref = canManageDefinition
    ? workspaceFactoryDefinitionPath(workspaceSlug, factoryQuery)
    : undefined;
  const published = data.release.kind === "published" ? data.release.release : null;
  const unpublished = data.release.kind === "unpublished";
  const stages = stageList(data.defaultStageNames ?? []);
  const defaultStages = data.defaultStageNames
    ? `the default stages${stages ? `, ${stages}` : ""}`
    : "the default stages, which couldn’t be loaded";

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
      return {
        brief: "couldn’t load workflows",
        details: ["Couldn’t load custom workflows. Open Workflows to try again."],
      };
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
    const blockedLabel = `${workflows.hasMore ? "At least " : ""}${blocked.length} can’t start sessions`;
    return {
      alert: blocked.length
        ? `${workflows.hasMore ? "at least " : ""}${plural(blocked.length, "workflow")} can’t start sessions`
        : undefined,
      brief:
        workflows.total === 0 && !workflows.hasMore
          ? "default stages"
          : workflows.hasMore
            ? `more than ${workflows.total} custom workflows`
            : plural(workflows.total, "custom workflow"),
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
          label={blockedLabel}
          value="needs_attention"
        />
      ) : undefined,
    };
  }

  function automationsRow(): RowContent {
    const automations = data.automations;
    if (!automations) {
      return {
        brief: "couldn’t load automations",
        details: ["Couldn’t load automations. Open Automations to try again."],
      };
    }
    if (automations.total === 0 && !automations.hasMore) {
      return {
        brief: "sessions start manually",
        details: [
          "Start sessions from Linear, GitHub or a schedule. None yet, so sessions start manually.",
        ],
      };
    }
    const prefix = automations.hasMore ? "At least " : "";
    const drafts = automations.total - automations.publishedCount;
    if (automations.publishedCount === 0) {
      return {
        brief: `${automations.hasMore ? "at least " : ""}${plural(drafts, "draft automation")}`,
        details: [
          automations.hasMore
            ? `At least ${plural(drafts, "draft automation")}. Open Automations to see which are published.`
            : `${plural(drafts, "draft automation")}. None published, so sessions start manually.`,
        ],
      };
    }
    const published = `${prefix}${plural(automations.publishedCount, "published automation")}`;
    return {
      brief: `${prefix.toLowerCase()}${plural(automations.publishedCount, "published automation")}`,
      details: [drafts > 0 ? `${published} and ${plural(drafts, "draft")}.` : `${published}.`],
    };
  }

  function connectorsRow(): RowContent {
    return {
      details: [
        "GitHub repositories, Linear teams and projects, and Slack channels that start sessions in this factory.",
      ],
    };
  }

  function agentsRow(): RowContent {
    if (data.agentsCount === null) {
      return { brief: "couldn’t load agents", details: ["Couldn’t load agents."] };
    }
    if (data.agentsCount === 0) {
      return {
        brief: "no agents",
        details: ["Reusable prompts and personas. None yet, so sessions use the factory default."],
      };
    }
    const pin = published
      ? published.pinnedImplementationAgent
        ? " The live release pins a custom agent."
        : " The live release uses the factory default."
      : "";
    return {
      brief: plural(data.agentsCount, "agent"),
      details: [`${plural(data.agentsCount, "agent")}.${pin}`],
    };
  }

  function contextRow(): RowContent {
    if (data.contextCount === null) {
      return { brief: "couldn’t load context", details: ["Couldn’t load context sources."] };
    }
    if (data.contextCount === 0) {
      // A removed source can still be pinned by the live release.
      return {
        brief: published?.pinnedContextCount ? "no active context sources" : "no context sources",
        details: [
          published?.pinnedContextCount
            ? `No active sources. The live release still pins ${published.pinnedContextCount}.`
            : "Repository documents pinned into runs. No sources yet.",
        ],
      };
    }
    const pin = published ? ` The live release pins ${published.pinnedContextCount}.` : "";
    return {
      brief: plural(data.contextCount, "context source"),
      details: [`${plural(data.contextCount, "source")}.${pin}`],
    };
  }

  function memoryRow(): RowContent {
    const memory = data.memory;
    if (!memory) return { brief: "couldn’t load memory", details: ["Couldn’t load memory notes."] };
    return {
      alert:
        memory.pendingReviewCount > 0
          ? `${plural(memory.pendingReviewCount, "memory note")} awaiting review`
          : undefined,
      brief:
        memory.approvedCount === 0
          ? "no approved notes"
          : plural(memory.approvedCount, "approved note"),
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
    if (data.scorersCount === null) {
      return { brief: "couldn’t load scorers", details: ["Couldn’t load scorers."] };
    }
    if (data.scorersCount === 0) {
      return {
        brief: "no scorers",
        details: ["Rubrics that score run output. None yet, so runs are not scored."],
      };
    }
    const pin = published ? ` The live release pins ${published.pinnedScorersCount}.` : "";
    return {
      brief: plural(data.scorersCount, "scorer"),
      details: [`${plural(data.scorersCount, "scorer")}.${pin}`],
    };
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
        brief: `${releaseLabel(published.activationNumber)} live${data.hasDraft ? ", draft saved" : ""}`,
        details: [
          `Edit the runtime, test it and publish releases. ${releaseLabel(published.activationNumber)} is live.${draft}`,
        ],
      };
    }
    if (unpublished) {
      return {
        brief:
          data.hasDraft === null
            ? "nothing published yet"
            : data.hasDraft
              ? "draft saved, not published"
              : "no draft saved",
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
      brief: "live release unavailable",
      details: ["Edit the runtime, test it and publish releases. Couldn’t load the live release."],
    };
  }

  function accessRow(): RowContent {
    if (data.activeGrantsCount === null) {
      return { brief: "couldn’t load access", details: ["Couldn’t load execution grants."] };
    }
    if (data.activeGrantsCount === 0) {
      // Who sessions run as comes from the release, not from the active count:
      // a release can pin a grant that was revoked later.
      if (published?.hasExecutionGrant) {
        return {
          brief: "the live release pins a grant",
          details: ["No active execution grants. The live release pins a grant."],
        };
      }
      return {
        brief: "no execution grants",
        details: [
          published
            ? "Who sessions run as. No execution grants yet, so sessions run as the person who starts them."
            : unpublished
              ? "Who sessions run as. No execution grants yet, so sessions will run as the person who starts them."
              : "Who sessions run as. No active execution grants.",
        ],
      };
    }
    return {
      brief: plural(data.activeGrantsCount, "execution grant"),
      details: [`${plural(data.activeGrantsCount, "active execution grant")}.`],
    };
  }

  const rowsByLabel: Record<string, () => RowContent> = {
    Workflows: workflowsRow,
    Automations: automationsRow,
    Connectors: connectorsRow,
    Agents: agentsRow,
    Context: contextRow,
    Memory: memoryRow,
    Scorers: scorersRow,
    "Runtime & Releases": runtimeRow,
    // Static copy, so it adds nothing to the phone summary line.
    Policies: () => ({
      details: [
        "Execution limits and delivery rules, saved to the release draft. The review-ready hold applies immediately.",
      ],
    }),
    Access: accessRow,
  };

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        // Phones name the factory in the status card below instead.
        className="max-sm:[&>div>p]:hidden"
        description={`What is live in ${factory.name}, what is set up, and what to do next.`}
        title="Overview"
      />

      <div className="min-w-0 space-y-10 max-sm:space-y-4">
        {unpublished ? (
          <SetupChecklist
            canManageDefinition={canManageDefinition}
            factoryName={factory.name}
            hasDraft={data.hasDraft}
            runtimeHref={runtimeHref}
            stages={stages}
          />
        ) : (
          <LiveRelease
            factoryId={factory.id}
            factoryName={factory.name}
            hasDraft={data.hasDraft}
            newSessionHref={workspaceSessionsPath(workspaceSlug, { ...factoryQuery, create: "1" })}
            release={published}
            runtimeHref={runtimeHref}
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
          />
        )}

        {unpublished ? (
          <p className="type-secondary text-muted sm:hidden">
            Everything further down is optional and can wait.
          </p>
        ) : null}

        {/* Phones: one sheet, one collapsed line per group. From sm: the groups written out. */}
        <div className="min-w-0 space-y-10 max-sm:space-y-0 max-sm:divide-y max-sm:divide-border max-sm:overflow-clip max-sm:rounded-panel max-sm:border max-sm:border-(--panel-edge) max-sm:bg-panel max-sm:shadow-(--shadow-panel)">
          {sections.map((group) => {
            const title = group.label ?? group.id;
            const rows = group.items.map((item) => ({
              item,
              content:
                !factory.canManage && managerOnlyRows.has(item.label)
                  ? {
                      brief: "needs manager access",
                      details: ["Needs factory manager access to this factory."],
                    }
                  : (rowsByLabel[item.label]?.() ?? { details: [] }),
            }));
            return (
              <PhoneDisclosure
                key={group.id}
                summary={groupSummary(rows.map(({ content }) => content))}
                title={title}
              >
                <ContentSection
                  className="max-sm:[&>header]:hidden"
                  description={groupDescriptions[group.id]}
                  headingId={`overview-${group.id}-h`}
                  id={`overview-${group.id}`}
                  title={title}
                >
                  <ListSheet className="max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:bg-transparent max-sm:shadow-none">
                    {rows.map(({ content, item }) => (
                      <OverviewLinkRow
                        details={content.details}
                        href={item.href}
                        key={item.label}
                        label={item.label}
                        status={content.status}
                      />
                    ))}
                  </ListSheet>
                </ContentSection>
              </PhoneDisclosure>
            );
          })}
        </div>

        {factory.canManage || showsManagerRows ? null : (
          <p className="type-secondary text-muted">
            Workflows, automations, connectors, context, memory and access are managed by factory
            managers.
          </p>
        )}
      </div>
    </PageContainer>
  );
}

/** While nothing is published: the three steps to the first session, one button on the current step. */
function SetupChecklist({
  canManageDefinition,
  factoryName,
  hasDraft,
  runtimeHref,
  stages,
}: {
  canManageDefinition: boolean;
  factoryName: string;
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
  // The step whose action comes next; phones show it in full and the others as one line.
  const currentStep = hasDraft ? 2 : 1;
  return (
    <ContentSection
      actions={<Status label="Not published" value="not_started" />}
      className="max-sm:space-y-3 max-sm:[&>header]:hidden"
      description="Three steps to the first session. Everything further down is optional and can wait."
      headingId="overview-setup-h"
      id="overview-setup"
      title="Set up this factory"
    >
      {/* Phones: the status first, in place of the section header. */}
      <div className="ui-sheet space-y-2 p-4 sm:hidden">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-base font-semibold text-foreground">{factoryName}</p>
          <Status label="Not published" value="not_started" />
        </div>
        <p className="type-secondary text-muted">
          Sessions can’t start until this factory publishes its first runtime release.
        </p>
        <p className="type-label flex items-center justify-between gap-3 pt-1 text-foreground">
          <span>Set up this factory</span>
          <span className="text-muted">Step {currentStep} of 3</span>
        </p>
        <div aria-hidden="true" className="flex gap-1">
          {[1, 2, 3].map((step) => (
            <span
              className={cn(
                "h-1 flex-1 rounded-full",
                step <= currentStep ? "bg-accent" : "bg-border",
              )}
              key={step}
            />
          ))}
        </div>
      </div>
      <ol className="ui-sheet divide-y divide-border">
        <OverviewSetupStep
          action={
            runtimeHref && unknownDraft ? (
              <ButtonLink className="ui-button shrink-0" href={runtimeHref} prefetch={false}>
                Open Runtime &amp; Releases
              </ButtonLink>
            ) : runtimeHref && hasDraft === false ? (
              <ButtonLink
                className="ui-button-primary shrink-0"
                href={runtimeHref}
                prefetch={false}
              >
                Configure runtime
              </ButtonLink>
            ) : undefined
          }
          description={
            !canManageDefinition
              ? `${configure} ${waiting}`
              : unknownDraft
                ? `${configure} ${unchecked}`
                : configure
          }
          current={currentStep === 1}
          number={1}
          status={hasDraft ? <Status label="Draft saved" value="healthy" /> : undefined}
          title="Configure the runtime"
        />
        <OverviewSetupStep
          action={
            runtimeHref && hasDraft ? (
              <ButtonLink
                className="ui-button-primary shrink-0"
                href={`${runtimeHref}${TEST_ANCHOR}`}
                prefetch={false}
              >
                Test and publish
              </ButtonLink>
            ) : undefined
          }
          description={
            !canManageDefinition
              ? `${test} ${waiting}`
              : hasDraft
                ? test
                : `${test} Needs a saved draft.`
          }
          current={currentStep === 2}
          note={hasDraft ? undefined : "Needs a saved draft"}
          number={2}
          title="Test and publish"
        />
        <OverviewSetupStep
          description="Start one from New session. Needs a published release."
          note="Needs a published release"
          number={3}
          title="Start a session"
        />
      </ol>
    </ContentSection>
  );
}

/** Once a release is live (or its status could not be loaded): what new sessions run. */
function LiveRelease({
  factoryId,
  factoryName,
  hasDraft,
  newSessionHref,
  release,
  runtimeHref,
  workspaceId,
  workspaceSlug,
}: {
  factoryId: string;
  factoryName: string;
  hasDraft: boolean | null;
  newSessionHref: string;
  /** Null when the release could not be loaded or verified. */
  release: FactoryOverviewPublishedRelease | null;
  runtimeHref?: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <ContentSection
      // Phones lead with the factory and its live release instead of the header.
      className={release ? "max-sm:[&>header]:hidden" : undefined}
      description="What every new session in this factory starts with."
      headingId="overview-live-h"
      id="overview-live"
      title="Live release"
    >
      {release ? (
        <div className="ui-sheet min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 p-4 sm:p-5">
            <div className="min-w-0 space-y-1">
              <p className="truncate text-base font-semibold text-foreground sm:hidden">
                {factoryName}
              </p>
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
            <ButtonLink
              className="ui-button-primary shrink-0 max-sm:w-full"
              href={newSessionHref}
              prefetch={false}
            >
              New session
            </ButtonLink>
          </div>
          <PhoneDisclosure
            className="border-t border-border"
            summary={[stageList(release.stageNames), release.repositoryName]
              .filter(Boolean)
              .join(" · ")}
            title="Release details"
          >
            <div className="px-4 pb-3 pt-2 max-sm:border-t max-sm:border-border sm:px-5">
              <MetadataList>
                <MetadataItem
                  label="Stages"
                  value={
                    <>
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
                    </>
                  }
                />
                <MetadataItem label="Repository" value={release.repositoryName ?? "Unavailable"} />
                <MetadataItem
                  label="Model"
                  value={`${formatProvider(release.agentProvider)} · ${release.agentModel}`}
                />
                {/* Sandbox and Runs as, with live status for the viewer. */}
                <FactoryEffectiveCredentials
                  activationNumber={release.activationNumber}
                  factoryId={factoryId}
                  fallback={{
                    mode: release.hasExecutionGrant ? "service" : "member",
                    agentProvider: release.agentProvider,
                    sandboxProvider: release.sandboxProvider,
                  }}
                  workspaceId={workspaceId}
                  workspaceSlug={workspaceSlug}
                />
                <MetadataItem
                  label="Skills and tools"
                  value={`${plural(release.pinnedSkillsCount, "skill")} · ${plural(release.pinnedMcpCount, "MCP tool")}`}
                />
              </MetadataList>
            </div>
          </PhoneDisclosure>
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
            <ButtonLink className="ui-button" href={runtimeHref} prefetch={false}>
              Open Runtime &amp; Releases
            </ButtonLink>
          ) : null}
        </div>
      )}
    </ContentSection>
  );
}
