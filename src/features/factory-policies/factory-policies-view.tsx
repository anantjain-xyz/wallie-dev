"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  canGuardHistoryTraversal,
  useHistoryTraversalGuard,
} from "@/components/app-shell/history-traversal-guard";
import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { ContentSection, EmptyState, PinnedStatus } from "@/components/ui/page-sections";
import { PinnedBar } from "@/components/ui/page-sections-client";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import {
  FactoryDefinitionSwitch,
  type FactoryDefinitionSelection,
} from "@/features/factory-definition/factory-definition-switch";
import { FactoryRunRetentionControls } from "@/features/factory-retention/factory-run-retention-controls";
import { DeliveryPolicySection } from "@/features/settings/delivery-policy-section";
import { ExecutionPolicySection } from "@/features/settings/execution-policy-section";
import { FactorySettingsProvider, useFactorySettings } from "@/features/settings/factory-settings";
import { ReviewReadyHoldSection } from "@/features/settings/review-ready-hold-section";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import {
  FACTORY_POLICIES_ANCHORS,
  factorySettingsPath,
  workspaceFactoryDefinitionPath,
} from "@/lib/routes";

type FactoryPoliciesViewProps = {
  factoryId: string;
  factoryName: string;
  factorySelection: FactoryDefinitionSelection;
  isDefaultFactory: boolean;
  workspaceId: string;
  workspaceSlug: string;
};

/**
 * Factory → Policies. Execution and delivery policy are sections of this
 * factory's definition draft, so they save to the draft and take effect only
 * when the draft is published in Runtime & Releases. The review-ready hold is a
 * live per-pipeline setting and run retention a live per-factory setting; both
 * apply as soon as they are saved. The page is operator-only, matching who may
 * save the draft and who may read or save retention limits.
 */
export function FactoryPoliciesView(props: FactoryPoliciesViewProps) {
  return (
    <FactorySettingsProvider
      canManage
      factoryId={props.factoryId}
      key={props.factoryId}
      workspaceId={props.workspaceId}
    >
      <FactoryPoliciesContent {...props} />
    </FactorySettingsProvider>
  );
}

function FactoryPoliciesContent({
  factoryId,
  factoryName,
  factorySelection,
  isDefaultFactory,
  workspaceId,
  workspaceSlug,
}: FactoryPoliciesViewProps) {
  const settings = useFactorySettings();
  const headingPrefix = useId();
  // The hold saves on its own, outside the draft, so it reports its edits here.
  const [holdDirty, setHoldDirty] = useState(false);
  // Run retention saves on its own too, and is not part of the draft.
  const [retentionDirty, setRetentionDirty] = useState(false);
  const dirty =
    holdDirty ||
    retentionDirty ||
    Boolean(settings && Object.keys(settings.dirtySections).length > 0);
  const busy = Boolean(settings?.busy);
  const { dialog: leaveDialog, historyNotice } = usePoliciesLeaveGuard(dirty, factoryId);
  useScrollToHashOnceSettled(settings?.phase !== "loading");
  if (!settings) return null;

  const { phase, snapshot, conflict, error, reload } = settings;
  const releasesHref = workspaceFactoryDefinitionPath(workspaceSlug, { factory: factoryId });
  const reviewHref = snapshot?.draft
    ? `${workspaceFactoryDefinitionPath(workspaceSlug, {
        factory: factoryId,
        draft: snapshot.draft.id,
        reviewActivation: snapshot.activationNumber,
      })}#candidate-tests`
    : releasesHref;
  const message = conflict ?? error;

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          <FactoryDefinitionSwitch
            dirty={dirty}
            disabled={busy}
            onDiscard={() => undefined}
            selection={factorySelection}
          />
        }
        actionsRightOnDesktop
        description="Limits and delivery rules for new sessions in this factory. Publishing stays in Runtime & Releases."
        eyebrow={factoryName}
        title="Policies"
      />
      <div className="space-y-10">
        {phase === "loading" ? (
          <p aria-busy="true" className="type-secondary text-muted" role="status">
            Loading policies…
          </p>
        ) : null}
        {phase === "error" && !snapshot ? (
          <div className="ui-sheet space-y-3 p-4 sm:p-5">
            <InlineActionMessage message={{ kind: "error", text: message ?? "" }} />
            <button
              className="ui-button"
              disabled={busy}
              onClick={() => void reload()}
              type="button"
            >
              Retry loading policies
            </button>
          </div>
        ) : null}
        {phase === "legacy" ? (
          <NoFactoryDefinition
            isDefaultFactory={isDefaultFactory}
            releasesHref={`${releasesHref}#factory-setup`}
            settingsHref={factorySettingsPath(workspaceSlug, "delivery-policy")}
          />
        ) : null}
        {snapshot ? (
          <>
            <PinnedBar>
              <PinnedStatus
                actions={
                  <>
                    <button
                      className="ui-button"
                      disabled={busy}
                      onClick={() => void reload()}
                      type="button"
                    >
                      Reload configuration
                    </button>
                    <Link className="ui-button-primary" href={reviewHref} prefetch={false}>
                      {snapshot.draft ? "Review & publish draft" : "Open Runtime & Releases"}
                    </Link>
                  </>
                }
                actionsLabel="Release actions"
                id="policies-release"
                items={[
                  {
                    label: "Live",
                    value: snapshot.published
                      ? `Release #${snapshot.activationNumber}`
                      : "Nothing published",
                    tone: snapshot.published ? "default" : "muted",
                  },
                  {
                    label: "Draft",
                    value: snapshot.draft ? "Saved, not published" : "No unpublished draft",
                    tone: snapshot.draft ? "default" : "muted",
                  },
                  {
                    label: "Unsaved",
                    value: dirty ? "Unsaved edits" : "No unsaved edits",
                    tone: dirty ? "warning" : "muted",
                  },
                ]}
              >
                {message ? (
                  <InlineActionMessage message={{ kind: "error", text: message }} />
                ) : null}
                {historyNotice ? (
                  <InlineActionMessage message={{ kind: "error", text: historyNotice }} />
                ) : null}
              </PinnedStatus>
            </PinnedBar>
            <ContentSection
              description={
                <PolicyScope href={releasesHref} kind="draft">
                  {snapshot.draft
                    ? "This factory has a saved draft that isn’t live yet."
                    : snapshot.published
                      ? `The live release is #${snapshot.activationNumber}.`
                      : "This factory has no live release yet."}
                </PolicyScope>
              }
              headingId={`${headingPrefix}-draft`}
              id="draft-policies"
              title="Draft policies"
            >
              <div className="space-y-4">
                <div id={FACTORY_POLICIES_ANCHORS["execution-policy"]}>
                  <ExecutionPolicySection canManage workspaceId={workspaceId} />
                </div>
                <div id={FACTORY_POLICIES_ANCHORS["delivery-policy"]}>
                  <DeliveryPolicySection
                    canManage
                    pipelineId={snapshot.pipeline.id}
                    workspaceId={workspaceId}
                  />
                </div>
              </div>
            </ContentSection>
            <ContentSection
              description={
                <PolicyScope kind="immediate">
                  It applies to the next review gate in {snapshot.pipeline.name}.
                </PolicyScope>
              }
              headingId={`${headingPrefix}-immediate`}
              id={FACTORY_POLICIES_ANCHORS["review-ready-hold"]}
              title="Review-ready hold"
            >
              <ReviewReadyHoldSection
                canManage
                onDirtyChange={setHoldDirty}
                pipelineId={snapshot.pipeline.id}
                workspaceId={workspaceId}
              />
            </ContentSection>
          </>
        ) : null}
        {/* Retention doesn't depend on the definition, so it shows in every phase. */}
        <ContentSection
          description={
            <PolicyScope kind="immediate">
              It applies to run content in {factoryName}, including content that already exists.
            </PolicyScope>
          }
          headingId={`${headingPrefix}-retention`}
          id={FACTORY_POLICIES_ANCHORS["run-retention"]}
          title="Run retention"
        >
          <FactoryRunRetentionControls
            factoryId={factoryId}
            factoryName={factoryName}
            onDirtyChange={setRetentionDirty}
            workspaceId={workspaceId}
          />
        </ContentSection>
      </div>
      {leaveDialog}
    </PageContainer>
  );
}

/** The label every block carries: does saving it need a publish, or is it live at once? */
function PolicyScope(
  props: { children: ReactNode } & ({ kind: "draft"; href: string } | { kind: "immediate" }),
) {
  return (
    <span className="block space-y-1">
      <span className="block font-medium text-foreground">
        {props.kind === "draft" ? (
          <>
            Saved to draft — publish in{" "}
            <Link className="underline underline-offset-2" href={props.href} prefetch={false}>
              Runtime &amp; Releases
            </Link>{" "}
            to apply.
          </>
        ) : (
          "Applies immediately. Not part of the draft."
        )}
      </span>
      <span className="block">{props.children}</span>
    </span>
  );
}

function NoFactoryDefinition({
  isDefaultFactory,
  releasesHref,
  settingsHref,
}: {
  isDefaultFactory: boolean;
  releasesHref: string;
  settingsHref: string;
}) {
  return (
    <EmptyState
      action={
        <>
          <Link className="ui-button-primary" href={releasesHref} prefetch={false}>
            Set up in Runtime &amp; Releases
          </Link>
          {isDefaultFactory ? (
            <Link className="ui-button" href={settingsHref} prefetch={false}>
              Open workspace policies in Settings
            </Link>
          ) : null}
        </>
      }
      description={
        isDefaultFactory
          ? "This workspace still uses its workspace-wide execution and delivery policies, which you edit in Settings → Integrations. Set up the factory definition to manage them here."
          : "Policies belong to a factory’s definition. Choose a repository and create this factory’s pipeline in Runtime & Releases first."
      }
      headingAs="h2"
      illustration="blueprint"
      title="No factory definition yet"
    />
  );
}

/**
 * Sections below the draft forms appear only after the settings load, too late
 * for the browser's own scroll to a `#section` link. Scroll there once they have.
 */
function useScrollToHashOnceSettled(settled: boolean) {
  const scrolled = useRef(false);
  useEffect(() => {
    if (!settled || scrolled.current) return;
    scrolled.current = true;
    const id = window.location.hash.slice(1);
    if (!id) return;
    let target: HTMLElement | null = null;
    try {
      target = document.getElementById(decodeURIComponent(id));
    } catch {
      return;
    }
    target?.scrollIntoView();
  }, [settled]);
}

/**
 * Unsaved policy edits survive only while the page is open. Ask before a reload,
 * a link to another page or factory, a sidebar navigation, or browser Back/Forward
 * drops them.
 */
function usePoliciesLeaveGuard(dirty: boolean, factoryId: string) {
  const router = useRouter();
  const { confirmDiscard, dialog } = useDiscardChangesDialog();
  const [returnFailed, setReturnFailed] = useState(false);
  const confirmLeave = useCallback(
    (leave: () => void) =>
      confirmDiscard({
        actionLabel: "Discard and leave",
        description:
          "Leaving this page will discard your unsaved policy edits. Saved drafts aren’t affected.",
        onDiscard: leave,
        title: "Leave without saving?",
      }),
    [confirmDiscard],
  );

  useEffect(() => {
    if (!dirty) return;
    function warnOnUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function guardLink(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest("a[href]");
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const destination = new URL(link.href);
      if (destination.origin !== window.location.origin) return;
      if (
        destination.pathname === window.location.pathname &&
        (destination.searchParams.get("factory") ?? factoryId) === factoryId
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const href = destination.pathname + destination.search + destination.hash;
      confirmLeave(() => router.push(href));
    }
    window.addEventListener("beforeunload", warnOnUnload);
    document.addEventListener("click", guardLink, true);
    const unregisterGuard = registerWorkspaceNavigationGuard(confirmLeave);
    return () => {
      unregisterGuard();
      window.removeEventListener("beforeunload", warnOnUnload);
      document.removeEventListener("click", guardLink, true);
    };
  }, [confirmLeave, dirty, factoryId, router]);

  useHistoryTraversalGuard(dirty, {
    isDirty: () => dirty,
    onHold(traverse) {
      setReturnFailed(false);
      confirmLeave(() => void traverse().catch(() => setReturnFailed(true)));
    },
    onReturnFailed: () => setReturnFailed(true),
  });

  let historyNotice = "";
  if (dirty && returnFailed) {
    historyNotice =
      "Could not move through browser history. Your edits are still here; save them before leaving.";
  } else if (dirty && !canGuardHistoryTraversal()) {
    historyNotice = "Save your edits before using Back or Forward. This browser may not warn you.";
  }
  return { dialog, historyNotice };
}
