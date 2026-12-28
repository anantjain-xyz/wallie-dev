"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import {
  BlockedNote,
  ContentSection,
  PinnedStatus,
  SectionNavLayout,
} from "@/components/ui/page-sections";
import { OnThisPage, PinnedBar, type OnThisPageGroup } from "@/components/ui/page-sections-client";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import {
  factoryAutomationSnapshotSchema,
  type FactoryAutomationDefinition,
} from "@/lib/factory-automations/contracts";
import type { AutomationSetupOptions } from "@/lib/factory-automations/operator-contracts";
import { factoryAutomationApiPath, workspaceAutomationPreviewPath } from "@/lib/routes";

import { useAutomationDraftNavigation } from "./automation-draft-navigation";
import { automationDryRunDescription } from "./automation-dry-run-panel";
import { AutomationEditorFields, readAutomationDraft } from "./automation-editor-fields";
import { rebaseAutomationDraft } from "./automation-editor-rebase";
import { automationStatuses } from "./automation-labels";
import { AutomationAssignmentPanel } from "./automation-revision-summary";
import { automationSettingChanges } from "./automation-revision-diff";
import { AutomationSchedulePreviewPending } from "./automation-schedule-preview";

const snapshotResponse = z.object({ automation: factoryAutomationSnapshotSchema });
type Snapshot = z.infer<typeof factoryAutomationSnapshotSchema>;
type Feedback =
  | { kind: "success" | "error"; message: string }
  | { kind: "conflict"; message: string }
  | { kind: "unconfirmed"; message: string; automationId?: string }
  | null;
type RebaseOptions = ReturnType<typeof rebaseAutomationDraft> & { latest: Snapshot };

class RuleRequestError extends Error {
  constructor(readonly status: number) {
    super("Automation request failed");
  }
}

async function requestRule(endpoint: string, command?: unknown) {
  const response = await fetch(endpoint, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    ...(command === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(command),
        }),
  });
  if (!response.ok) throw new RuleRequestError(response.status);
  return snapshotResponse.parse(await response.json()).automation;
}

function draftError(field: string | number | undefined) {
  if (field === "name") return "Enter an automation name of up to 120 characters.";
  if (field === "target" || field === "executionGrant")
    return "Choose an approved execution target.";
  if (field === "stateIds") return "Choose at least one Linear state.";
  return "Check the trigger, filter values, and assigned target. Each filter must be unique.";
}

export function AutomationEditor({
  workspaceId,
  workspaceSlug,
  factoryId,
  afterId,
  revisionSelected,
  initial,
  setup,
  setupFailed,
  setupHref,
  savedRepositoryName,
  savedNames,
  published,
  schedulePreview,
  dryRun,
  live,
  historyBadge,
}: {
  workspaceId: string;
  workspaceSlug: string;
  factoryId: string;
  afterId?: string;
  revisionSelected: boolean;
  initial?: Snapshot;
  setup: AutomationSetupOptions | null;
  setupFailed: boolean;
  setupHref?: string;
  savedRepositoryName?: string | null;
  /** Names for the saved draft's assignment, shown read-only under step 2. */
  savedNames?: { agent: string | null; workflow: string | null } | null;
  /** The live revision: what the pinned bar calls "Published" and Publish compares against. */
  published?: {
    id: string;
    revision: number;
    definition: FactoryAutomationDefinition;
    paused: boolean | null;
  } | null;
  /** "Next scheduled times" for the saved schedule, streamed by the page. */
  schedulePreview?: ReactNode;
  /** The dry run sheet for the saved draft (step 3). */
  dryRun?: ReactNode;
  /** The unnumbered Status and Event history sections, once published. */
  live?: ReactNode;
  /** A badge for "Event history" in "On this page", e.g. "1 waiting". */
  historyBadge?: string;
}) {
  const router = useRouter();
  const navigation = useAutomationDraftNavigation();
  const [snapshot, setSnapshot] = useState(initial);
  const [fields, setFields] = useState({ initial: initial?.revision.definition, reset: 0 });
  const [dirty, setEditorDirty] = useState(false);
  const [action, setAction] = useState<"saving" | "publishing" | "loading" | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [rebaseOptions, setRebaseOptions] = useState<RebaseOptions | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Every definition sent, because any unanswered create may be the one that was saved.
  const createAttempt = useRef<{ id: string; sent: FactoryAutomationDefinition[] } | null>(null);
  const inFlight = useRef(false);
  const endpoint = factoryAutomationApiPath(workspaceId, factoryId, snapshot?.automationId);
  const canSave = snapshot || setup?.assignment;
  const canPublish =
    snapshot && !dirty && snapshot.draftRevisionId !== snapshot.publishedRevisionId;
  const archived = Boolean(snapshot?.archivedAt);
  const comparedRule = rebaseOptions?.latest ?? snapshot;
  const [editedSteps, setEditedSteps] = useState({ trigger: false, target: false });
  const baseline = useRef<Record<string, string> | null>(null);

  // What the form held when it last matched the saved draft. Used only when the fields don't
  // yet make a complete definition to compare with the saved one.
  useEffect(() => {
    if (form.current) baseline.current = serializeForm(form.current);
  }, [fields.reset, snapshot?.draftRevisionId]);

  function setDirty(value: boolean) {
    setEditorDirty(value);
    navigation.setDirty(value);
  }

  /** Marks each step whose fields differ from the saved draft, for the "Edited" badges. */
  function measureEdited(
    saved: FactoryAutomationDefinition | undefined,
    initial: FactoryAutomationDefinition | undefined,
  ) {
    // Selects update their hidden inputs on the next render; compare after it.
    setTimeout(() => {
      const element = form.current;
      if (!element) return;
      const next = { trigger: false, target: false };
      const draft = readAutomationDraft(element, setup, initial);
      if (saved && draft.success) {
        next.trigger = !sameSettings(draft.data, saved, triggerSettings);
        next.target = !sameSettings(draft.data, saved, targetSettings);
      } else {
        const current = serializeForm(element);
        const previous = baseline.current ?? {};
        for (const name of new Set([...Object.keys(current), ...Object.keys(previous)])) {
          if (current[name] !== previous[name])
            next[name === "assignment" ? "target" : "trigger"] = true;
        }
        const field = draft.success ? undefined : draft.error.issues[0]?.path[0];
        if (field !== undefined)
          next[targetSettings.includes(String(field)) ? "target" : "trigger"] = true;
      }
      setEditedSteps(next);
    }, 0);
  }

  function changed() {
    setDirty(true);
    if (feedback?.kind !== "conflict") setFeedback(null);
    measureEdited(snapshot?.revision.definition, fields.initial);
  }

  function rulePath(automation: string, revision?: string) {
    return workspaceAutomationPreviewPath(workspaceSlug, {
      factory: factoryId,
      afterId,
      automation,
      revision,
    });
  }

  async function perform(kind: "saving" | "publishing" | "loading", work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    navigation.setBusy(true);
    setAction(kind);
    setFeedback(null);
    try {
      await work();
    } catch (error) {
      if (kind === "loading") {
        setFeedback({
          kind: "conflict",
          message: "Couldn’t load the saved draft. Your edits are still here.",
        });
      } else if (error instanceof RuleRequestError && error.status === 409) {
        setFeedback({
          kind: "conflict",
          message:
            "This automation changed. Your edits are still here. Review the saved draft before retrying.",
        });
      } else {
        const status = error instanceof RuleRequestError ? error.status : 0;
        if (status === 403 || status === 404 || status === 422) {
          setFeedback({
            kind: "error",
            message:
              status === 422
                ? "The definition, schedule, or execution target is no longer valid. Check the fields and factory setup."
                : "This automation is unavailable. Your edits are still here.",
          });
        } else {
          setFeedback({
            kind: "unconfirmed",
            automationId: snapshot?.automationId ?? createAttempt.current?.id,
            message:
              "Couldn’t confirm the update. Your edits are still here. Check the saved draft before trying again.",
          });
        }
      }
    } finally {
      inFlight.current = false;
      navigation.setBusy(false);
      setAction(null);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || archived || feedback?.kind === "conflict") return;
    const definition = readAutomationDraft(event.currentTarget, setup, fields.initial);
    if (!definition.success) {
      setFeedback({ kind: "error", message: draftError(definition.error.issues[0]?.path[0]) });
      return;
    }
    void perform("saving", async () => {
      if (snapshot) {
        const saved = await requestRule(endpoint, {
          action: "save",
          expectedRevisionId: snapshot.draftRevisionId,
          definition: definition.data,
        });
        if (saved.automationId !== snapshot.automationId) throw new Error("Unexpected automation");
        setSnapshot(saved);
        setDirty(false);
        setFeedback({
          kind: "success",
          message: `Draft revision ${saved.revision.revision} saved.`,
        });
        if (!initial || revisionSelected) router.replace(rulePath(saved.automationId));
        else router.refresh();
        return;
      }
      const attempt = createAttempt.current ?? { id: crypto.randomUUID(), sent: [] };
      createAttempt.current = attempt;
      attempt.sent.push(definition.data);
      const automationId = attempt.id;
      let created: Snapshot;
      try {
        created = await requestRule(endpoint, { automationId, definition: definition.data });
      } catch (error) {
        if (!(error instanceof RuleRequestError) || error.status !== 409) throw error;
        created = await requestRule(factoryAutomationApiPath(workspaceId, factoryId, automationId));
        if (created.automationId !== automationId) throw new Error("Unexpected automation");
        const saved = JSON.stringify(created.revision.definition);
        if (saved !== JSON.stringify(definition.data)) {
          const base = attempt.sent.find((sent) => JSON.stringify(sent) === saved);
          prepareRebase(created, base ?? attempt.sent[0], definition.data);
          return;
        }
      }
      if (created.automationId !== automationId) throw new Error("Unexpected automation");
      setDirty(false);
      router.replace(rulePath(created.automationId));
    });
  }

  function publish() {
    if (!snapshot || !canPublish || archived || feedback?.kind === "conflict") return;
    void perform("publishing", async () => {
      const published = await requestRule(endpoint, {
        action: "publish",
        expectedRevisionId: snapshot.draftRevisionId,
      });
      if (
        published.automationId !== snapshot.automationId ||
        published.revision.id !== snapshot.draftRevisionId ||
        published.publishedRevisionId !== snapshot.draftRevisionId
      ) {
        throw new Error("Unexpected published revision");
      }
      setSnapshot(published);
      setFeedback({
        kind: "success",
        message: `Revision ${published.revision.revision} published.`,
      });
      if (!initial) router.replace(rulePath(published.automationId));
      else router.refresh();
    });
  }

  function applyRebase(latest: Snapshot, definition: FactoryAutomationDefinition) {
    const hasChanges = JSON.stringify(definition) !== JSON.stringify(latest.revision.definition);
    setSnapshot(latest);
    setFields(({ reset }) => ({ initial: definition, reset: reset + 1 }));
    setDirty(hasChanges);
    setRebaseOptions(null);
    measureEdited(latest.revision.definition, definition);
    setFeedback({
      kind: "success",
      message: hasChanges
        ? `Merged with revision ${latest.revision.revision}. Review and save the draft.`
        : `Revision ${latest.revision.revision} is current.`,
    });
  }

  function prepareRebase(
    latest: Snapshot,
    base: FactoryAutomationDefinition,
    edits: FactoryAutomationDefinition,
  ) {
    if (latest.archivedAt) {
      setSnapshot(latest);
      setFeedback({
        kind: "error",
        message: "This automation is archived. Your edits are still here.",
      });
      return;
    }
    const options = rebaseAutomationDraft(base, edits, latest.revision.definition);
    if (!options.conflicts.length) {
      applyRebase(latest, options.keepEdits);
      return;
    }
    setRebaseOptions({ latest, ...options });
    setFeedback({
      kind: "conflict",
      message: `Both drafts changed: ${new Intl.ListFormat("en").format(options.conflicts)}. Choose which values to keep.`,
    });
  }

  function useLatestRevision() {
    if (!snapshot || !form.current) return;
    const edits = readAutomationDraft(form.current, setup, fields.initial);
    if (!edits.success) {
      setFeedback({
        kind: "conflict",
        message: "Complete the automation fields before merging with the current draft.",
      });
      return;
    }
    void perform("loading", async () => {
      const latest = await requestRule(endpoint);
      if (latest.automationId !== snapshot.automationId) throw new Error("Unexpected automation");
      prepareRebase(latest, snapshot.revision.definition, edits.data);
    });
  }

  const setupNotice = !setup?.assignment ? (
    setupFailed ? (
      <p role="alert" className="text-sm text-danger">
        Could not check approved targets. Refresh this page to try again.
      </p>
    ) : setupHref ? (
      <BlockedNote href={setupHref} linkLabel="Review Runtime & Releases setup">
        No approved agent or workflow is available. Check the release, its execution grant, and its
        credential binding.
      </BlockedNote>
    ) : (
      <p className="type-secondary max-w-[65ch] text-muted">
        No approved agent or workflow is available. Ask a workspace owner or admin to check Runtime
        &amp; Releases setup.
      </p>
    )
  ) : null;

  const hasUnpublishedDraft = Boolean(
    snapshot && snapshot.draftRevisionId !== snapshot.publishedRevisionId,
  );
  const conflict = feedback?.kind === "conflict";
  const saveDisabled =
    !canSave || archived || action !== null || conflict || Boolean(snapshot && !dirty);
  const publishDisabled = !canPublish || archived || action !== null || conflict;
  const livePublished =
    snapshot?.publishedRevisionId && snapshot.publishedRevisionId === snapshot.revision.id
      ? { id: snapshot.revision.id, revision: snapshot.revision.revision }
      : published && published.id === snapshot?.publishedRevisionId
        ? published
        : null;
  const pausedState =
    published && livePublished && published.id === livePublished.id ? published.paused : null;
  const comparison =
    snapshot && hasUnpublishedDraft && published && published.id === snapshot.publishedRevisionId
      ? automationSettingChanges(published.definition, snapshot.revision.definition, setup)
      : null;
  const isSchedule =
    ((snapshot?.revision.definition ?? fields.initial)?.trigger.kind ?? "schedule") === "schedule";

  const groups: OnThisPageGroup[] = [
    {
      label: "Configure",
      items: [
        {
          id: "automation-trigger",
          label: "Trigger",
          number: 1,
          badge: dirty && editedSteps.trigger ? { tone: "edited", text: "Edited" } : undefined,
        },
        {
          id: "automation-target",
          label: "Agent or workflow",
          number: 2,
          badge: dirty && editedSteps.target ? { tone: "edited", text: "Edited" } : undefined,
        },
      ],
    },
    {
      label: "Release",
      items: [
        { id: "automation-dry-run", label: "Dry run", number: 3 },
        {
          id: "automation-publish",
          label: "Publish",
          number: 4,
          badge: canPublish && !archived ? { tone: "edited", text: "Ready" } : undefined,
        },
      ],
    },
    ...(live
      ? [
          {
            label: "Live",
            items: [
              { id: "automation-status", label: "Status" },
              {
                id: "automation-event-history",
                label: "Event history",
                badge: historyBadge ? { tone: "neutral" as const, text: historyBadge } : undefined,
              },
            ],
          },
        ]
      : []),
  ];

  const feedbackRow =
    feedback?.kind === "success" ? (
      <p className="text-sm text-success" role="status">
        {feedback.message}
      </p>
    ) : feedback ? (
      <div className="space-y-2" role="alert">
        <p className="text-sm text-danger">{feedback.message}</p>
        {feedback.kind === "conflict" && comparedRule ? (
          <div className="flex flex-wrap gap-2">
            <ButtonLink
              className="ui-button"
              href={rulePath(comparedRule.automationId)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open saved draft (new tab)
            </ButtonLink>
            {rebaseOptions ? (
              <>
                <Button
                  className="ui-button"
                  type="button"
                  onClick={() => applyRebase(rebaseOptions.latest, rebaseOptions.keepEdits)}
                >
                  Keep my values for conflicts
                </Button>
                <Button
                  className="ui-button"
                  type="button"
                  onClick={() => applyRebase(rebaseOptions.latest, rebaseOptions.keepSaved)}
                >
                  Use saved values for conflicts
                </Button>
              </>
            ) : (
              <Button
                className="ui-button"
                type="button"
                onClick={useLatestRevision}
                disabled={action !== null}
              >
                Merge with saved draft
              </Button>
            )}
          </div>
        ) : null}
        {feedback.kind === "unconfirmed" && feedback.automationId ? (
          <ButtonLink
            className="ui-button"
            href={rulePath(feedback.automationId)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open saved draft (new tab)
          </ButtonLink>
        ) : null}
      </div>
    ) : null;

  const pinned = (
    <PinnedBar>
      <PinnedStatus
        actions={
          <Button
            className={dirty || !snapshot ? "ui-button ui-button-primary" : "ui-button"}
            disabled={saveDisabled}
            form={FORM_ID}
            type="submit"
          >
            <ActionButtonLabel
              idle="Save draft"
              pending={action === "saving"}
              pendingLabel="Saving…"
            />
          </Button>
        }
        actionsLabel="Draft actions"
        items={[
          {
            label: "Published",
            tone: livePublished ? "default" : "muted",
            value:
              livePublished && snapshot ? (
                <>
                  <Link
                    className="text-accent underline underline-offset-2"
                    href={rulePath(snapshot.automationId, livePublished.id)}
                  >
                    Revision {livePublished.revision}
                  </Link>
                  {pausedState !== null ? (
                    <Status
                      compact
                      label={
                        (pausedState ? automationStatuses.paused : automationStatuses.enabled).label
                      }
                      value={
                        (pausedState ? automationStatuses.paused : automationStatuses.enabled).value
                      }
                    />
                  ) : null}
                </>
              ) : snapshot?.publishedRevisionId ? (
                "Couldn’t load the published revision"
              ) : (
                "Not published"
              ),
          },
          {
            label: "Saved draft",
            tone: snapshot && hasUnpublishedDraft ? "default" : "muted",
            value: !snapshot ? (
              "Not saved yet"
            ) : hasUnpublishedDraft ? (
              <a className="text-accent underline underline-offset-2" href="#automation-publish">
                Revision {snapshot.revision.revision} · not published
              </a>
            ) : (
              "Same as published"
            ),
          },
          {
            label: "Working copy",
            tone: dirty ? "warning" : "muted",
            value: <span role="status">{dirty ? "Unsaved edits" : "No unsaved edits"}</span>,
          },
        ]}
      >
        {feedbackRow || navigation.historyNotice ? (
          <>
            {feedbackRow}
            {navigation.historyNotice ? (
              <p className="text-sm text-muted">{navigation.historyNotice}</p>
            ) : null}
          </>
        ) : null}
      </PinnedStatus>
    </PinnedBar>
  );

  const publishSection = (
    <ContentSection
      description="Publishing makes the saved draft the revision that starts sessions."
      headingId="automation-publish-h"
      id="automation-publish"
      number={4}
      title="Publish"
    >
      <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
        {!snapshot ? (
          <p className="type-secondary text-muted">Save the draft before publishing.</p>
        ) : !hasUnpublishedDraft ? (
          <p className="type-secondary text-muted">The saved draft is the published revision.</p>
        ) : (
          <>
            <div className="space-y-1">
              <p className="font-medium text-foreground">
                {livePublished
                  ? `Revision ${snapshot.revision.revision} replaces Revision ${livePublished.revision}`
                  : snapshot.publishedRevisionId
                    ? `Revision ${snapshot.revision.revision} replaces the published revision`
                    : `Revision ${snapshot.revision.revision} goes live`}
              </p>
              <p className="type-secondary max-w-[65ch] text-muted" id="automation-publish-effect">
                {snapshot.publishedRevisionId
                  ? "Pending events for the previous revision won’t start sessions. Publishing doesn’t resume a paused automation."
                  : "Publishing enables this automation for matching events."}
              </p>
            </div>
            {comparison ? (
              <div className="space-y-2">
                <h3 className="ui-label">
                  {comparison.length === 1
                    ? "1 changed setting"
                    : comparison.length
                      ? `${comparison.length} changed settings`
                      : "No changed settings"}
                </h3>
                {comparison.length ? (
                  <MetadataList>
                    {comparison.map((change) => (
                      <MetadataItem
                        key={change.label}
                        label={change.label}
                        value={
                          change.before !== null && change.after !== null ? (
                            <span className="break-words">
                              <span className="text-muted line-through">{change.before}</span>{" "}
                              <span aria-hidden="true" className="text-muted">
                                →
                              </span>
                              <span className="sr-only">changes to</span> {change.after}
                            </span>
                          ) : (
                            "Changed"
                          )
                        }
                      />
                    ))}
                  </MetadataList>
                ) : null}
              </div>
            ) : null}
            {dirty ? (
              <p className="type-secondary text-muted">
                Save your edits first. Publishing uses the saved draft.
              </p>
            ) : null}
          </>
        )}
        {!snapshot || hasUnpublishedDraft ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            <Button
              type="button"
              className={!publishDisabled ? "ui-button ui-button-primary" : "ui-button"}
              aria-describedby={snapshot ? "automation-publish-effect" : undefined}
              onClick={publish}
              disabled={publishDisabled}
            >
              <ActionButtonLabel
                idle={snapshot?.publishedRevisionId ? "Publish revision" : "Publish and enable"}
                pending={action === "publishing"}
                pendingLabel="Publishing…"
              />
            </Button>
          </div>
        ) : null}
      </div>
    </ContentSection>
  );

  return (
    <SectionNavLayout nav={<OnThisPage groups={groups} />}>
      {pinned}
      <div className="mt-8 min-w-0 space-y-10">
        <form
          id={FORM_ID}
          ref={form}
          onSubmit={save}
          onChange={changed}
          aria-busy={action !== null}
          aria-label="Automation settings"
          className="min-w-0"
        >
          <AutomationEditorFields
            key={fields.reset}
            initial={fields.initial}
            setup={setup}
            savedRepositoryName={savedRepositoryName}
            changed={changed}
            disabled={!canSave || action !== null || archived || rebaseOptions !== null}
            targetBlocked={!canSave}
            targetNotice={setupNotice}
            schedulePanel={
              snapshot && isSchedule && schedulePreview ? (
                schedulePreview
              ) : (
                <AutomationSchedulePreviewPending />
              )
            }
            assignmentPanel={
              snapshot && savedNames ? (
                <AutomationAssignmentPanel
                  grantVersion={snapshot.revision.definition.executionGrant.version}
                  names={savedNames}
                  revision={snapshot.revision.revision}
                  target={snapshot.revision.definition.target}
                />
              ) : null
            }
          />
        </form>
        <ContentSection
          description={
            !snapshot
              ? "Check the saved draft against a sample event. No session starts."
              : dirty
                ? `Tests the saved draft, Revision ${snapshot.revision.revision}. Save to test your edits.`
                : automationDryRunDescription(isSchedule)
          }
          headingId="automation-dry-run-h"
          id="automation-dry-run"
          number={3}
          title="Dry run"
        >
          {snapshot && dryRun ? (
            dryRun
          ) : (
            <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
              <p className="type-secondary text-muted">Save the draft to test it.</p>
              <Button className="ui-button" disabled type="button">
                Test sample event
              </Button>
            </div>
          )}
        </ContentSection>
        {publishSection}
        {live}
      </div>
    </SectionNavLayout>
  );
}

const FORM_ID = "automation-editor-form";

const triggerSettings = ["name", "trigger", "filters"];
const targetSettings = [
  "target",
  "executionGrant",
  "servicePrincipalId",
  "budgetPayerMemberId",
  "credentialBindingId",
];

function sameSettings(
  a: FactoryAutomationDefinition,
  b: FactoryAutomationDefinition,
  keys: readonly string[],
) {
  const pick = (definition: FactoryAutomationDefinition) =>
    keys.map((key) => definition[key as keyof FactoryAutomationDefinition]);
  return JSON.stringify(pick(a)) === JSON.stringify(pick(b));
}

/** Every named form value, so "Edited" can say which step changed. */
function serializeForm(form: HTMLFormElement) {
  const values: Record<string, string> = {};
  for (const [name, value] of new FormData(form)) {
    if (typeof value !== "string") continue;
    values[name] = name in values ? `${values[name]}\n${value}` : value;
  }
  return values;
}
