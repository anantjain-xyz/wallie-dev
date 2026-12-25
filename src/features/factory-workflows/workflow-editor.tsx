"use client";

import { cn } from "@/lib/utils";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { registerWorkspaceNavigationGuard } from "@/components/app-shell/workspace-navigation-guard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { BackLink } from "@/components/ui/back-link";
import { Button, ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { GlassFill } from "@/components/ui/glass";
import {
  ContentSection,
  ListRow,
  ListSheet,
  PAGE_WIDTH_WITH_NAV,
  PinnedStatus,
  SectionNavLayout,
  type PinnedStatusItem,
} from "@/components/ui/page-sections";
import { OnThisPage, PinnedBar, type OnThisPageItem } from "@/components/ui/page-sections-client";
import { PAGE_HEADER_TITLE_CLASS, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import { Status } from "@/components/ui/status";
import { Tooltip } from "@/components/ui/tooltip";
import {
  isFactoryWriteRejection,
  type EditorDiagnostic,
} from "@/features/factory-definition/editor-requests";
import type {
  WorkflowAuthoringCommand,
  WorkflowAuthoringSnapshot,
  WorkflowEditorCatalog,
  WorkflowReferenceKind,
  WorkflowReferencePage,
} from "@/lib/factory-workflows/authoring-contracts";
import { workflowEditorReferencePins } from "@/lib/factory-workflows/editor-reference-pins";
import { workflowTemplates } from "@/lib/factory-workflows/workflow-templates";
import {
  workspaceFactoryDefinitionPath,
  workspaceGovernancePath,
  workspaceWorkflowDetailPath,
  workspaceWorkflowsPath,
} from "@/lib/routes";

import {
  checkWorkflowAuthoringCommand,
  loadCurrentWorkflowEditor,
  loadMoreWorkflowReferences,
  reconcileWorkflowAuthoringCommand,
  sameWorkflowEditorBase,
  submitWorkflowAuthoringCommand,
  type WorkflowCommandReceipt,
  workflowDraftNeedsRebase,
} from "./authoring-client";
import { DeleteWorkflowDraftButton } from "./delete-workflow-draft";
import {
  EdgeFields,
  NodeFields,
  PolicyFields,
  WorkflowOptions,
  nodeOptions,
  transitionName,
  workflowFieldId,
} from "./editor-fields";
import {
  deleteEditorNode,
  initialGraph,
  makeNode,
  nextEditorId,
  nodeLabels,
  updateEditorEdge,
  workflowLayers,
  type WorkflowGraphDraft,
} from "./editor-graph";
import {
  diagnosticSection,
  diagnosticStep,
  diagnosticTransition,
  editedSections,
  issueLabel,
  stepSummary,
  stepsInRunningOrder,
  transitionDetail,
  workflowSectionTitles,
  type WorkflowEditorSection,
} from "./editor-outline";
import {
  emptyTemplateRoles,
  keepEarlierWorkflowDraftRecovery,
  removeEarlierWorkflowDraftRecovery,
  useEarlierWorkflowDraftRecoveries,
  useWorkflowDraftRecovery,
  writeWorkflowDraftRecovery,
  type DraftRecovery,
} from "./editor-recovery";
import { productDeliveryDraft, productDeliveryGraphBlockers } from "./product-delivery-draft";
import { TemplateSetup } from "./template-setup";

const mapBox =
  "absolute grid content-center gap-0.5 rounded-content border border-border-strong bg-sheet px-1.5 text-left hover:border-border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-pressed:border-accent aria-pressed:bg-accent-soft forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:-outline-offset-2 forced-colors:aria-pressed:outline-[Highlight]";
const rowHeader =
  "flex min-h-11 w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 px-4 py-3 text-left text-muted hover:bg-control-hover focus-visible:outline-2 focus-visible:-outline-offset-2! focus-visible:outline-accent aria-expanded:bg-accent-soft aria-expanded:text-foreground sm:px-5";
const badge = "type-annotation shrink-0 rounded-full px-1.5 py-px font-medium";
const groupTitle = "text-sm font-semibold text-foreground";

/** The read-only map of the workflow above the step list. Choosing a box opens that step. */
function WorkflowMap({
  graph,
  selected,
  pick,
  names,
}: {
  graph: WorkflowGraphDraft;
  selected: number | null;
  pick: (index: number) => void;
  names: ReturnType<typeof nodeOptions>;
}) {
  const layers = workflowLayers(graph);
  const boxWidth = 100;
  const boxHeight = 56;
  const horizontalGap = 8;
  const verticalGap = 12;
  const gutter = 2;
  const positions = new Map(
    layers.flatMap((layer, col) =>
      layer.map(
        (id, row) =>
          [
            id,
            {
              x: gutter + col * (boxWidth + horizontalGap),
              y: gutter + row * (boxHeight + verticalGap),
            },
          ] as const,
      ),
    ),
  );
  const width =
    2 * gutter + layers.length * boxWidth + Math.max(0, layers.length - 1) * horizontalGap;
  const height =
    2 * gutter +
    Math.max(1, ...layers.map((layer) => layer.length)) * (boxHeight + verticalGap) -
    verticalGap;
  return (
    <div
      aria-label="Workflow graph"
      className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain"
      role="group"
    >
      <div className="relative" style={{ width, height }}>
        {graph.edges.map((edge, index) => {
          const from = positions.get(edge.from);
          const to = positions.get(edge.to);
          if (!from || !to || edge.from === edge.to) return null;
          const forward = to.x >= from.x;
          const x = from.x + (forward ? boxWidth : 0);
          const y = from.y + boxHeight / 2;
          const dx = to.x + (forward ? 0 : boxWidth) - x;
          const dy = to.y + boxHeight / 2 - y;
          return (
            <span
              key={index}
              aria-hidden="true"
              className={`pointer-events-none absolute origin-left border-t ${edge.kind === "loop" || edge.kind === "route" ? "border-dashed border-accent" : "border-border-strong"}`}
              style={{
                left: x,
                top: y,
                width: Math.hypot(dx, dy),
                transform: `rotate(${Math.atan2(dy, dx)}rad)`,
              }}
            />
          );
        })}
        {layers.flat().map((id) => {
          const index = graph.nodes.findIndex((node) => node.id === id);
          const node = graph.nodes[index];
          const position = positions.get(id);
          if (!node || !position) return null;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={selected === index}
              className={mapBox}
              onClick={() => pick(index)}
              style={{ left: position.x, top: position.y, width: boxWidth, height: boxHeight }}
            >
              <Tooltip content={names[index]?.label} disabled={!names[index]?.label}>
                <span className="line-clamp-2 text-xs font-medium leading-4 text-foreground wrap-anywhere">
                  {names[index]?.label}
                </span>
              </Tooltip>
              <span className="type-annotation truncate text-muted">
                {nodeLabels[node.kind]}
                {graph.entryNodeId === id ? " · Entry" : ""}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The header of one accordion row (a step or a transition): opens and closes its fields. */
function RowHeader({
  id,
  panelId,
  open,
  title,
  detail,
  issues,
  toggle,
}: {
  id: string;
  panelId: string;
  open: boolean;
  title: string;
  detail: string;
  issues: number;
  toggle: () => void;
}) {
  return (
    <h3>
      <button
        id={id}
        type="button"
        aria-controls={panelId}
        aria-expanded={open}
        className={rowHeader}
        onClick={toggle}
      >
        <ChevronDownIcon
          className={cn("size-3 self-center text-foreground", !open && "-rotate-90")}
        />
        <span className="text-sm font-semibold text-foreground wrap-anywhere">{title}</span>
        <span className="text-[13px] wrap-anywhere">{detail}</span>
        {issues ? (
          <span className={`${badge} bg-danger-soft text-danger`}>{issueLabel(issues)}</span>
        ) : null}
      </button>
    </h3>
  );
}

const diagnosticLabels = {
  entryNodeId: "Entry step",
  nodes: "Step",
  edges: "Transition",
  routePolicy: "Workflow limits",
  delegationPolicy: "Delegation limits",
  grants: "Execution grant",
  repositorySets: "Secondary repositories",
} as Readonly<Record<string, string>>;

/** "Section · item" for a field to fix, e.g. "Steps · Route · Foreman". */
function diagnosticLabel(
  path: EditorDiagnostic["path"],
  graph: WorkflowGraphDraft,
  names: ReturnType<typeof nodeOptions>,
) {
  const step = diagnosticStep(path, graph);
  const transition = graph.edges[diagnosticTransition(path)];
  const item =
    step !== -1
      ? names[step]?.label || "Step"
      : transition
        ? transitionName(transition, names)
        : (diagnosticLabels[String(path[0])] ?? "Workflow");
  return `${workflowSectionTitles[diagnosticSection(path)]} · ${item}`;
}

type Notice = { kind: "status" | "alert"; message: string };
const staleDraft =
  "The saved workflow or its factory definition changed. Your edits are still here. Load the latest draft to continue.";
type DraftAction = "save" | "publish" | "reload" | "check";
/** A number is the position among the copies kept from earlier visits. */
type RecoverySource = "working" | "kept" | number;
type DraftConfirmation =
  | { kind: "reload" }
  | { kind: "restore"; source: RecoverySource }
  | { kind: "leave"; proceed: () => void };
type BrowserNavigation = EventTarget & {
  traverseTo: (key: string) => { finished: Promise<unknown> };
};
type TraversalEvent = Event & {
  navigationType: string;
  destination: { key: string; url: string; sameDocument: boolean };
};
const catalogLabels = {
  prompts: "prompt revisions",
  approvers: "approvers",
  profiles: "execution profiles",
  writers: "repository writers",
} satisfies Record<WorkflowReferenceKind, string>;

function appendReferencePage(choices: WorkflowEditorCatalog, page: WorkflowReferencePage) {
  const seen = new Set(choices[page.catalog].map(({ id }) => id));
  return {
    ...choices,
    [page.catalog]: [...choices[page.catalog], ...page.items.filter(({ id }) => !seen.has(id))],
    nextCursors: { ...choices.nextCursors, [page.catalog]: page.nextCursor },
  };
}

function refreshReferenceChoices(
  previous: WorkflowEditorCatalog,
  latest: WorkflowEditorCatalog,
  snapshot: WorkflowAuthoringSnapshot,
) {
  const pins = workflowEditorReferencePins(snapshot.graph);
  function keepPaged<Choice extends { id: string }>(
    kind: WorkflowReferenceKind,
    prior: Choice[],
    fresh: Choice[],
  ) {
    const seen = new Set(fresh.map(({ id }) => id));
    return [...fresh, ...prior.filter(({ id }) => !seen.has(id) && !pins[kind].has(id))];
  }
  return {
    ...latest,
    prompts: keepPaged("prompts", previous.prompts, latest.prompts),
    profiles: keepPaged("profiles", previous.profiles, latest.profiles),
  };
}

function startingGraph(snapshot: WorkflowAuthoringSnapshot, choices: WorkflowEditorCatalog) {
  return snapshot.template?.id === "product-delivery"
    ? productDeliveryDraft(choices)
    : initialGraph;
}

export function WorkflowEditor({
  initial,
  endpoint,
  workspaceSlug,
  factoryId,
  canOpenPipeline,
  recoveryOwner,
  choices: initialChoices,
}: {
  initial: WorkflowAuthoringSnapshot;
  endpoint: string;
  workspaceSlug: string;
  factoryId: string;
  canOpenPipeline: boolean;
  recoveryOwner: string;
  choices: WorkflowEditorCatalog;
}) {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const historical = initial.selectedDraftId !== null;
  const [graph, setGraph] = useState<WorkflowGraphDraft>(
    () => initial.selectedDraftGraph ?? initial.graph ?? startingGraph(initial, initialChoices),
  );
  const [{ snapshot, choices }, setEditorData] = useState({
    snapshot: initial,
    choices: initialChoices,
  });
  const [nodeIndex, setNodeIndex] = useState(0);
  const [edgeIndex, setEdgeIndex] = useState(0);
  // One step and one transition are open at a time; their rows can also be closed.
  const [stepOpen, setStepOpen] = useState(true);
  const [transitionOpen, setTransitionOpen] = useState(true);
  const [diagnostics, setDiagnostics] = useState<EditorDiagnostic[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [action, setAction] = useState<DraftAction | WorkflowReferenceKind | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [roles, setRoles] = useState(emptyTemplateRoles);
  const [confirmation, setConfirmation] = useState<DraftConfirmation | null>(null);
  const confirmationOrigin = useRef<HTMLElement | null>(null);
  const editorTitle = useRef<HTMLHeadingElement>(null);
  const restoredKeptCopy = useRef(false);
  // Whether the working recovery copy holds this visit's edits, not an earlier visit's.
  const ownsWorkingRecovery = useRef(false);
  const [focusRequest, setFocusRequest] = useState<{ fieldId: string } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<{
    command: WorkflowAuthoringCommand;
    receipt?: WorkflowCommandReceipt;
  } | null>(null);
  const submitting = useRef(false);
  const templateStart = startingGraph(snapshot, choices);
  const graphJson = JSON.stringify(graph);
  const graphDirty =
    graphJson !== JSON.stringify(snapshot.selectedDraftGraph ?? snapshot.graph ?? templateStart);
  const rebase = workflowDraftNeedsRebase(snapshot);
  const editorProps = { graph, edit: setGraph, diagnostics };
  const currentDraftId = snapshot.draftId;
  const template = workflowTemplates.find(
    ({ id, version }) => id === snapshot.template?.id && version === snapshot.template.version,
  );
  const productDelivery = template?.id === "product-delivery";
  const readOnly = historical || (!snapshot.baseDefinition && !productDelivery);
  const runtimeBlockers = choices.productDeliveryPublishBlockers ?? [];
  const graphBlockers = productDelivery ? productDeliveryGraphBlockers(graph, choices) : [];
  const hasPublishBlockers = runtimeBlockers.length > 0 || graphBlockers.length > 0;
  const canConfigureTemplate =
    !!template &&
    !snapshot.draftId &&
    (!productDelivery || (!!choices.templateSource && !runtimeBlockers.length));
  const configuringTemplate = canConfigureTemplate && !graphDirty;
  const hasSelectedTemplateRoles = Object.values(roles).some(Boolean);
  // Role picks live outside the graph. Editing the starter must not hide them
  // or let a save discard them before they are applied or cleared.
  const hasUnappliedTemplateRoles = canConfigureTemplate && hasSelectedTemplateRoles;
  const dirty = !historical && (graphDirty || hasUnappliedTemplateRoles);
  const recoveryKey = `wallie:workflow-draft:v1:${recoveryOwner}:${endpoint}`;
  const keptRecoveryKey = `${recoveryKey}:kept`;
  const earlierRecoveryKey = `${recoveryKey}:earlier`;
  const workingRecovery = useWorkflowDraftRecovery(recoveryKey);
  const keptRecovery = useWorkflowDraftRecovery(keptRecoveryKey);
  const earlierRecoveries = useEarlierWorkflowDraftRecoveries(earlierRecoveryKey);
  const copy: DraftRecovery = {
    graph,
    roles,
    draftId: snapshot.draftId,
    activationId: snapshot.activationId,
    baseActivationId: snapshot.baseDefinition?.activationId ?? null,
  };
  const recoveryPayload = dirty ? JSON.stringify(copy) : null;
  const currentRevision = snapshot.recentDrafts.find(({ id }) => id === currentDraftId)?.revision;
  const liveRevision = snapshot.recentDrafts.find(
    ({ id }) => id === snapshot.publishedDraftId,
  )?.revision;
  const selectedRevision = snapshot.recentDrafts.find(
    ({ id }) => id === snapshot.selectedDraftId,
  )?.revision;
  const live = snapshot.publishedDraftId !== null;
  const viewingLive = historical && snapshot.selectedDraftId === snapshot.publishedDraftId;
  const publishReason = unconfirmed
    ? "Check the last change before publishing."
    : hasConflict
      ? "Load the latest draft before publishing."
      : rebase
        ? "The factory definition changed. Save this draft against the current definition before publishing."
        : !currentDraftId
          ? "Save a draft before publishing."
          : dirty
            ? "Save your changes before publishing."
            : currentDraftId === snapshot.publishedDraftId
              ? "This draft is already published."
              : hasPublishBlockers || !snapshot.baseDefinition
                ? "Complete the requirements below before publishing."
                : null;
  const saveBlocked =
    !!unconfirmed ||
    hasConflict ||
    (configuringTemplate && !productDelivery) ||
    hasUnappliedTemplateRoles ||
    (!!currentDraftId && !graphDirty && !rebase);
  const names = nodeOptions(graph.nodes, choices.prompts);
  const settingsHref = canOpenPipeline
    ? workspaceFactoryDefinitionPath(workspaceSlug, { factory: factoryId })
    : undefined;
  const grantsHref = `${workspaceGovernancePath(workspaceSlug, { factory: factoryId })}#execution-grants`;
  const selectedNode = graph.nodes[nodeIndex];
  const stepCatalogs: WorkflowReferenceKind[] = [];
  if (selectedNode?.kind === "agent" || selectedNode?.kind === "route") {
    stepCatalogs.push("prompts", "profiles");
  }
  if (selectedNode?.kind === "review") stepCatalogs.push("prompts");
  if (selectedNode?.kind === "join") stepCatalogs.push("writers");
  if (selectedNode?.kind === "human-gate" && !selectedNode.anyoneCanApprove) {
    stepCatalogs.push("approvers");
  }

  useEffect(() => {
    if (recoveryPayload) {
      if (
        !ownsWorkingRecovery.current &&
        !keepEarlierWorkflowDraftRecovery(recoveryKey, earlierRecoveryKey)
      )
        return;
      writeWorkflowDraftRecovery(recoveryKey, recoveryPayload);
    } else if (ownsWorkingRecovery.current) writeWorkflowDraftRecovery(recoveryKey, null);
    ownsWorkingRecovery.current = !!recoveryPayload;
  }, [earlierRecoveryKey, recoveryKey, recoveryPayload]);

  useEffect(() => {
    if (!dirty) return;
    const warnOnUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const guardLink = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return;
      const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
      if (
        !anchor ||
        (anchor.target && anchor.target.toLowerCase() !== "_self") ||
        anchor.hasAttribute("download")
      )
        return;
      const destination = new URL(anchor.href, window.location.href);
      if (
        destination.origin !== window.location.origin ||
        destination.protocol !== window.location.protocol ||
        destination.pathname.startsWith("//") ||
        (destination.pathname === window.location.pathname &&
          destination.search === window.location.search)
      )
        return;
      event.preventDefault();
      const href = destination.pathname + destination.search + destination.hash;
      confirmationOrigin.current = anchor;
      setConfirmation({
        kind: "leave",
        proceed: () => {
          startNavigation(href);
          router.push(href);
        },
      });
    };
    const navigation = (window as Window & { navigation?: BrowserNavigation }).navigation;
    let permittedKey: string | null = null;
    const guardHistory = (event: Event) => {
      const { navigationType, destination } = event as TraversalEvent;
      if (navigationType !== "traverse" || !destination?.sameDocument || !event.cancelable) return;
      const target = new URL(destination.url);
      if (target.pathname === window.location.pathname && target.search === window.location.search)
        return;
      if (permittedKey === destination.key) {
        permittedKey = null;
        return;
      }
      event.preventDefault();
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      confirmationOrigin.current = focused;
      setConfirmation({
        kind: "leave",
        proceed: () => {
          if (!navigation) return;
          permittedKey = destination.key;
          void navigation.traverseTo(destination.key).finished.catch(() => {
            permittedKey = null;
          });
        },
      });
    };
    window.addEventListener("beforeunload", warnOnUnload);
    document.addEventListener("click", guardLink, true);
    navigation?.addEventListener("navigate", guardHistory);
    const unregisterGuard = registerWorkspaceNavigationGuard((navigate, trigger) => {
      confirmationOrigin.current = trigger;
      setConfirmation({ kind: "leave", proceed: navigate });
    });
    return () => {
      unregisterGuard();
      window.removeEventListener("beforeunload", warnOnUnload);
      document.removeEventListener("click", guardLink, true);
      navigation?.removeEventListener("navigate", guardHistory);
    };
  }, [dirty, router, startNavigation]);

  useEffect(() => {
    if (!focusRequest) return;
    let element = document.getElementById(focusRequest.fieldId);
    if (!element || element.matches(":disabled")) {
      element =
        (focusRequest.fieldId.endsWith("-grantId")
          ? document.getElementById("workflow-edit-join")
          : null) ?? document.getElementById("workflow-diagnostics");
    }
    for (
      let details = element?.closest("details");
      details;
      details = details.parentElement?.closest("details")
    ) {
      details.open = true;
    }
    element?.focus();
  }, [focusRequest]);

  function focusDiagnostic(path: EditorDiagnostic["path"]) {
    const step = diagnosticStep(path, graph);
    if (step !== -1) openStep(step);
    const transition = diagnosticTransition(path);
    if (transition !== -1) openTransition(transition);
    setFocusRequest({ fieldId: workflowFieldId(path) });
  }

  function openStep(index: number) {
    setNodeIndex(index);
    setStepOpen(true);
  }

  function openTransition(index: number) {
    setEdgeIndex(index);
    setTransitionOpen(true);
  }

  async function loadMoreReferences(catalog: WorkflowReferenceKind) {
    const cursor = choices.nextCursors[catalog];
    if (submitting.current || cursor === null) return;
    submitting.current = true;
    setAction(catalog);
    setNotice(null);
    try {
      const page = await loadMoreWorkflowReferences(endpoint, catalog, cursor);
      setEditorData((current) => ({
        ...current,
        choices: appendReferencePage(current.choices, page),
      }));
      setNotice({ kind: "status", message: `More ${catalogLabels[catalog]} loaded.` });
    } catch (failure) {
      if (isFactoryWriteRejection(failure) && failure.status === 409) setHasConflict(true);
      setNotice({
        kind: "alert",
        message:
          isFactoryWriteRejection(failure) && failure.status === 409
            ? staleDraft
            : "Couldn’t load more references. Try again.",
      });
    } finally {
      submitting.current = false;
      setAction(null);
    }
  }

  async function run(nextAction: DraftAction) {
    if (submitting.current || (nextAction !== "reload" && readOnly)) return;
    if (nextAction === "save" && hasUnappliedTemplateRoles) {
      setNotice({
        kind: "alert",
        message: "Use template in draft to apply the selected roles before saving.",
      });
      return;
    }
    submitting.current = true;
    setAction(nextAction);
    setNotice(null);
    setDiagnostics([]);
    setFocusRequest(null);
    let pending = nextAction === "check" ? unconfirmed : null;
    try {
      if (nextAction === "reload") {
        const latest = await loadCurrentWorkflowEditor(endpoint);
        setEditorData((current) =>
          sameWorkflowEditorBase(current.snapshot.baseDefinition, latest.snapshot.baseDefinition)
            ? {
                snapshot: latest.snapshot,
                choices: refreshReferenceChoices(current.choices, latest.choices, latest.snapshot),
              }
            : latest,
        );
        if (ownsWorkingRecovery.current) writeWorkflowDraftRecovery(recoveryKey, null);
        restoredKeptCopy.current = false;
        setGraph(latest.snapshot.graph ?? startingGraph(latest.snapshot, latest.choices));
        setRoles(emptyTemplateRoles);
        setNodeIndex(0);
        setEdgeIndex(0);
        setHasConflict(false);
        setUnconfirmed(null);
        setNotice({ kind: "status", message: "Latest draft loaded." });
        return;
      }
      if (nextAction !== "check") {
        if (unconfirmed) return;
        const expected = {
          draftId: snapshot.draftId,
          activationId: snapshot.activationId,
          baseDefinition: snapshot.baseDefinition,
        };
        const requestId = crypto.randomUUID();
        const command =
          nextAction === "save"
            ? { action: "save" as const, requestId, expected, graph, rebase }
            : currentDraftId && snapshot.baseDefinition && !publishReason
              ? {
                  action: "publish" as const,
                  requestId,
                  expected: {
                    ...expected,
                    draftId: currentDraftId,
                    baseDefinition: snapshot.baseDefinition,
                  },
                }
              : null;
        if (!command) return;
        pending = { command };
      }
      if (!pending) return;
      const { command } = pending;
      const receipt =
        pending.receipt ??
        (nextAction === "check"
          ? await checkWorkflowAuthoringCommand(endpoint, command)
          : await submitWorkflowAuthoringCommand(endpoint, command));
      if (!receipt) {
        setNotice({
          kind: "alert",
          message:
            "No receipt yet. Your edits are still here. Check again or load the latest draft before trying again.",
        });
        return;
      }
      if (receipt.action !== command.action) throw new Error("Unexpected workflow receipt.");
      pending = { command, receipt };
      const result = await reconcileWorkflowAuthoringCommand(
        endpoint,
        initial.workflowId,
        command,
        receipt,
      );
      const success = command.action === "publish" ? "Workflow published." : "Draft saved.";
      setUnconfirmed(null);
      if (result.moved) {
        setHasConflict(true);
        setNotice({
          kind: "alert",
          message: `${success} ${staleDraft}`,
        });
        return;
      }
      const savedGraph = result.snapshot.graph ?? startingGraph(result.snapshot, choices);
      const keepEdits =
        nextAction === "check" &&
        (command.action === "save" ? graphJson !== JSON.stringify(command.graph) : dirty);
      if (command.action === "save" && !keepEdits) {
        if (ownsWorkingRecovery.current) writeWorkflowDraftRecovery(recoveryKey, null);
        if (restoredKeptCopy.current) writeWorkflowDraftRecovery(keptRecoveryKey, null);
        restoredKeptCopy.current = false;
      }
      setEditorData((current) => ({
        ...current,
        snapshot: { ...result.snapshot, selectedDraftGraph: null, selectedDraftId: null },
      }));
      if (!keepEdits) {
        setGraph(savedGraph);
        setNodeIndex(
          Math.max(
            0,
            savedGraph.nodes.findIndex(({ id }) => id === graph.nodes[nodeIndex]?.id),
          ),
        );
        setEdgeIndex(
          Math.max(
            0,
            savedGraph.edges.findIndex(({ id }) => id === graph.edges[edgeIndex]?.id),
          ),
        );
      }
      setHasConflict(false);
      setNotice({
        kind: "status",
        message: keepEdits ? `${success} Your newer edits are still here.` : success,
      });
    } catch (failure) {
      if (nextAction === "reload") {
        setNotice({
          kind: "alert",
          message: "Couldn’t load the latest draft. Your edits are still here. Try again.",
        });
      } else if (
        pending &&
        (pending.receipt || nextAction === "check" || !isFactoryWriteRejection(failure))
      ) {
        setUnconfirmed(pending);
        setNotice({
          kind: "alert",
          message: pending.receipt
            ? pending.command.action === "publish"
              ? "Workflow published. Check the exact draft to see what’s current."
              : "Draft saved. Check the exact draft to see what’s current."
            : "Couldn’t confirm this change. Check its status before trying again.",
        });
      } else if (isFactoryWriteRejection(failure)) {
        if (failure.status === 409) setHasConflict(true);
        setDiagnostics(failure.diagnostics);
        if (failure.diagnostics.length) focusDiagnostic(failure.diagnostics[0]!.path);
        setNotice({
          kind: "alert",
          message:
            failure.status === 409
              ? staleDraft
              : failure.diagnostics.length
                ? `${pending?.command.action === "publish" ? "Not published" : "Draft not saved"}. Fix ${failure.diagnostics.length === 1 ? "1 field" : `${failure.diagnostics.length} fields`}, then try again.`
                : failure.status === 422 && pending?.command.action === "publish"
                  ? failure.message
                  : failure.status === 403
                    ? "You need permission to manage this factory to change the workflow."
                    : "Couldn’t change this workflow. Load the latest draft before trying again.",
        });
      }
    } finally {
      submitting.current = false;
      setAction(null);
    }
  }

  function requestConfirmation(next: DraftConfirmation, origin: HTMLElement) {
    confirmationOrigin.current = origin;
    setConfirmation(next);
  }

  const recovery =
    confirmation?.kind === "restore"
      ? confirmation.source === "kept"
        ? keptRecovery
        : confirmation.source === "working"
          ? workingRecovery
          : (earlierRecoveries[confirmation.source] ?? null)
      : null;

  function removeRecovery(source: RecoverySource) {
    if (typeof source === "number") removeEarlierWorkflowDraftRecovery(earlierRecoveryKey, source);
    else writeWorkflowDraftRecovery(source === "kept" ? keptRecoveryKey : recoveryKey, null);
  }

  function confirmDraftAction(keepCopy = false) {
    if (!confirmation) return;
    if (keepCopy && !writeWorkflowDraftRecovery(keptRecoveryKey, recoveryPayload)) {
      setNotice({
        kind: "alert",
        message: "This tab couldn’t store a recovery copy. Your edits are still here.",
      });
      setConfirmation(null);
      return;
    }
    setConfirmation(null);
    if (confirmation.kind === "leave") {
      if (ownsWorkingRecovery.current) writeWorkflowDraftRecovery(recoveryKey, null);
      confirmation.proceed();
    } else if (confirmation.kind === "reload") {
      void run("reload");
    } else if (recovery) {
      restoredKeptCopy.current = confirmation.source === "kept";
      // The restored copy becomes the unsaved edits, which get their own copy.
      if (confirmation.source !== "kept") removeRecovery(confirmation.source);
      setGraph(recovery.graph);
      setRoles(recovery.roles);
      setNodeIndex(0);
      setEdgeIndex(0);
      setNotice({
        kind: "status",
        message: "Recovery copy restored as unsaved edits. Review them before saving.",
      });
    }
  }

  function addStep() {
    const id = nextEditorId("step", graph.nodes);
    setGraph({
      ...graph,
      nodes: [...graph.nodes, makeNode(id, "deterministic")],
      entryNodeId: graph.entryNodeId || id,
    });
    openStep(graph.nodes.length);
    setFocusRequest({ fieldId: workflowFieldId(["nodes", graph.nodes.length, "kind"]) });
  }

  function removeStep() {
    const next = deleteEditorNode(graph, nodeIndex);
    const survivor = Math.min(nodeIndex, next.nodes.length - 1);
    setGraph(next);
    setNodeIndex(Math.max(0, survivor));
    setEdgeIndex(0);
    setFocusRequest({
      fieldId: survivor < 0 ? "workflow-add-step" : workflowFieldId(["nodes", survivor, "kind"]),
    });
  }

  function addTransition() {
    const from = graph.nodes[nodeIndex]?.id ?? graph.nodes[0]?.id;
    const to = graph.nodes.find(({ id }) => id !== from)?.id;
    if (!from || !to) return;
    setGraph({
      ...graph,
      edges: [
        ...graph.edges,
        { id: nextEditorId("transition", graph.edges), kind: "next", from, to },
      ],
    });
    openTransition(graph.edges.length);
    setFocusRequest({ fieldId: workflowFieldId(["edges", graph.edges.length, "kind"]) });
  }

  const pageFor = (draft?: string) =>
    workspaceWorkflowDetailPath(workspaceSlug, initial.workflowId, { factory: factoryId, draft });
  const recoveryHasOlderHead =
    recovery &&
    (recovery.draftId !== snapshot.draftId ||
      recovery.activationId !== snapshot.activationId ||
      recovery.baseActivationId !== (snapshot.baseDefinition?.activationId ?? null));

  function removeTransition() {
    const survivor = Math.min(edgeIndex, graph.edges.length - 2);
    setGraph(updateEditorEdge(graph, edgeIndex));
    setEdgeIndex(Math.max(0, survivor));
    // The removed row's button may unmount, so keep focus on the transitions that remain.
    setFocusRequest({
      fieldId:
        survivor >= 0
          ? `workflow-transition-${survivor}`
          : graph.nodes.length >= 2
            ? "workflow-add-transition"
            : "workflow-transitions-heading",
    });
  }

  const directoryHref = workspaceWorkflowsPath(workspaceSlug, { factory: factoryId });
  const definitionMissing = !snapshot.baseDefinition && !historical && !productDelivery;
  const showTemplateRoles =
    (configuringTemplate || hasUnappliedTemplateRoles) && !!snapshot.template;
  // A template other than Product delivery has no steps until its roles are applied.
  const templateCreatesSteps = configuringTemplate && !productDelivery;
  const firstNumber = showTemplateRoles ? 1 : 0;
  const savedBase = snapshot.selectedDraftGraph ?? snapshot.graph ?? templateStart;
  const edited = historical ? new Set<WorkflowEditorSection>() : editedSections(graph, savedBase);
  const issues = { steps: 0, transitions: 0, limits: 0 };
  for (const { path } of diagnostics) issues[diagnosticSection(path)] += 1;
  const stepIssues = (index: number) =>
    diagnostics.filter(({ path }) => diagnosticStep(path, graph) === index).length;
  const transitionIssues = (index: number) =>
    diagnostics.filter(({ path }) => diagnosticTransition(path) === index).length;
  const requirementsLeft =
    productDelivery && !historical ? runtimeBlockers.length + graphBlockers.length : 0;
  const sectionBadge = (section: WorkflowEditorSection): OnThisPageItem["badge"] =>
    issues[section]
      ? { tone: "issue", text: issueLabel(issues[section]) }
      : edited.has(section)
        ? { tone: "edited", text: "Edited" }
        : undefined;
  const showDeleteDraft = !live && !historical;
  const onThisPage = [
    {
      label: "Build",
      items: [
        ...(showTemplateRoles
          ? [{ id: "workflow-template-roles", label: "Template roles", number: 1 }]
          : []),
        {
          id: "workflow-steps",
          label: workflowSectionTitles.steps,
          number: firstNumber + 1,
          badge: sectionBadge("steps"),
        },
        {
          id: "workflow-transitions",
          label: workflowSectionTitles.transitions,
          number: firstNumber + 2,
          badge: sectionBadge("transitions"),
        },
        {
          id: "workflow-limits",
          label: workflowSectionTitles.limits,
          number: firstNumber + 3,
          badge: sectionBadge("limits"),
        },
      ],
    },
    {
      label: "Release",
      items: [
        {
          id: "workflow-publish",
          label: "Publish",
          number: firstNumber + 4,
          badge: requirementsLeft
            ? { tone: "warning" as const, text: `${requirementsLeft} left` }
            : undefined,
        },
      ],
    },
    ...(snapshot.recentDrafts.length || showDeleteDraft
      ? [
          {
            label: "More",
            items: [
              ...(snapshot.recentDrafts.length
                ? [{ id: "recent-drafts", label: "Recent drafts" }]
                : []),
              ...(showDeleteDraft ? [{ id: "workflow-delete", label: "Delete draft" }] : []),
            ],
          },
        ]
      : []),
  ];

  const statusItems: PinnedStatusItem[] = [
    {
      label: "Published",
      tone: live ? "default" : "muted",
      value: !live ? (
        "Not published"
      ) : viewingLive ? (
        `${liveRevision ? `From draft ${liveRevision}` : "Yes"} · Viewing it`
      ) : (
        <Link
          className="text-accent underline underline-offset-2"
          href={pageFor(snapshot.publishedDraftId ?? undefined)}
        >
          {liveRevision ? `From draft ${liveRevision}` : "View published version"}
        </Link>
      ),
    },
    {
      label: "Saved draft",
      tone: currentDraftId ? "default" : "muted",
      value: currentDraftId ? (currentRevision ? `Draft ${currentRevision}` : "Saved") : "None yet",
    },
    {
      label: "Working copy",
      tone: !historical && dirty ? "warning" : "muted",
      value: (
        <span role="status">
          {historical
            ? `${selectedRevision ? `Draft ${selectedRevision}` : "Saved draft"} · Read only`
            : dirty
              ? "Unsaved changes"
              : readOnly
                ? "Read only"
                : "No unsaved edits"}
        </span>
      ),
    },
  ];

  // While there are unsaved edits, the working slot holds those edits. Copies
  // from earlier visits stay on offer until they are restored or removed.
  const recoverySources: RecoverySource[] = readOnly
    ? []
    : [
        ...(!dirty && keptRecovery ? (["kept"] as const) : []),
        ...earlierRecoveries.keys(),
        ...(!dirty && workingRecovery ? (["working"] as const) : []),
      ];
  const recoveryBanners = recoverySources.map((source, position) => {
    const label =
      position === 0
        ? "recovery copy"
        : position === 1
          ? "interrupted edits"
          : `interrupted edits ${position}`;
    return (
      <div key={source} className="flex flex-wrap items-center justify-between gap-3">
        <p className="type-secondary min-w-0 flex-1 text-warning">
          {source === "kept"
            ? "You kept a recovery copy after a draft conflict."
            : source === "working"
              ? "This tab recovered unsaved changes from your last visit."
              : "This tab recovered unsaved changes from an earlier visit."}{" "}
          These changes aren’t saved or published.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            className="ui-button"
            type="button"
            disabled={!!action}
            onClick={(event) =>
              requestConfirmation({ kind: "restore", source }, event.currentTarget)
            }
          >
            Review {label}
          </Button>
          <Button
            className="ui-button"
            type="button"
            disabled={!!action}
            onClick={() => removeRecovery(source)}
          >
            Remove {label}
          </Button>
        </div>
      </div>
    );
  });
  const historyNote = historical ? (
    <p className="type-secondary text-muted">
      {viewingLive
        ? "Viewing the published draft."
        : selectedRevision && currentRevision && selectedRevision < currentRevision
          ? "Viewing an earlier draft"
          : selectedRevision && !live
            ? "Viewing an unpublished draft"
            : "Viewing a different draft"}
      {viewingLive ? " It is read-only." : ". It is read-only."}
    </p>
  ) : null;
  const saveHelp = hasUnappliedTemplateRoles ? (
    <p className="type-secondary text-muted" id="workflow-save-help">
      <span>Use template in draft to apply the selected roles before saving.</span>{" "}
      <a className="text-accent underline underline-offset-2" href="#workflow-template-roles">
        Go to Template roles
      </a>
    </p>
  ) : null;
  const barMessages =
    historyNote || saveHelp || notice || recoveryBanners.length ? (
      <div className="max-h-56 min-w-0 space-y-3 overflow-y-auto">
        {historyNote}
        {saveHelp}
        {notice ? (
          <div
            id="workflow-diagnostics"
            tabIndex={-1}
            role={notice.kind}
            className="min-w-0 space-y-2 focus:outline-none"
          >
            <p className={`text-sm ${notice.kind === "alert" ? "text-danger" : "text-success"}`}>
              {notice.message}
            </p>
            {diagnostics.length ? (
              <ul
                aria-label="Fields to fix"
                className="list-disc space-y-1 ps-5 text-sm text-danger"
              >
                {diagnostics.map(({ path, message }, index) => (
                  <li key={index}>
                    <button
                      type="button"
                      className="inline text-left wrap-anywhere"
                      onClick={() => focusDiagnostic(path)}
                    >
                      <span className="font-medium underline underline-offset-2">
                        {diagnosticLabel(path, graph, names)}
                      </span>
                      : {message}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {recoveryBanners}
      </div>
    ) : null;

  const draftActions = (
    <>
      {!historical && (snapshot.draftId || hasConflict || unconfirmed) ? (
        <Button
          type="button"
          className={hasConflict && !unconfirmed ? "ui-button-primary" : "ui-button"}
          disabled={!!action}
          onClick={(event) => {
            if (dirty) requestConfirmation({ kind: "reload" }, event.currentTarget);
            else void run("reload");
          }}
        >
          {action === "reload" ? "Loading latest draft…" : "Load latest draft"}
        </Button>
      ) : null}
      {unconfirmed ? (
        <Button
          type="button"
          className="ui-button-primary"
          disabled={!!action}
          onClick={() => void run("check")}
        >
          {action === "check" ? "Checking status…" : "Check change status"}
        </Button>
      ) : null}
      {historical ? (
        <ButtonLink className="ui-button ui-button-primary" href={pageFor()}>
          Open current draft
        </ButtonLink>
      ) : null}
      {!readOnly ? (
        <Button
          type="button"
          className={publishReason && !saveBlocked ? "ui-button-primary" : "ui-button"}
          disabled={!!action || saveBlocked}
          aria-describedby={saveHelp ? "workflow-save-help" : undefined}
          onClick={() => void run("save")}
        >
          {action === "save" ? "Saving…" : rebase ? "Update and save draft" : "Save draft"}
        </Button>
      ) : null}
    </>
  );

  const publishFix = unconfirmed
    ? "Go to Check change status"
    : hasConflict
      ? "Go to Load latest draft"
      : rebase || !currentDraftId || dirty
        ? "Go to Save draft"
        : null;
  const publishHelp = historical
    ? "This draft is read-only. Open the current draft to publish."
    : definitionMissing
      ? "Publish a factory definition in Runtime & Releases first."
      : (publishReason ?? "Ready to publish.");
  const liveNote = live
    ? `${liveRevision ? `Draft ${liveRevision}` : "The published version"} stays published until you publish again.`
    : "Nothing is published yet, so new sessions can’t pick this workflow.";

  const templateNote = (
    <div className="ui-sheet p-4 sm:p-5">
      <p className="type-secondary text-muted">
        The template creates these when you use it in the draft.{" "}
        <a className="text-accent underline underline-offset-2" href="#workflow-template-roles">
          Go to Template roles
        </a>
      </p>
    </div>
  );
  const runningOrder = stepsInRunningOrder(graph);
  const transitionTitle = (edge: WorkflowGraphDraft["edges"][number]) =>
    `${names.find(({ id }) => id === edge.from)?.label ?? "Unavailable step"} → ${names.find(({ id }) => id === edge.to)?.label ?? "Unavailable step"}`;

  return (
    <PageContainer className={PAGE_WIDTH_WITH_NAV}>
      <PageHeader
        actionsRightOnDesktop
        eyebrow={<BackLink href={directoryHref}>Back to workflows</BackLink>}
        eyebrowAsPlain
        titleAsChild
        title={
          <h1 ref={editorTitle} tabIndex={-1} className={PAGE_HEADER_TITLE_CLASS}>
            {initial.displayName}
          </h1>
        }
        description={
          template ? `${template.label} template · v${template.version}` : "Blank workflow"
        }
        actions={
          snapshot.recentDrafts.length ? (
            <ButtonAnchor className="ui-button" href="#recent-drafts">
              Recent drafts
            </ButtonAnchor>
          ) : undefined
        }
      />
      <SectionNavLayout nav={<OnThisPage groups={onThisPage} />}>
        {definitionMissing ? (
          <section
            aria-labelledby="workflow-definition-required"
            className="ui-sheet space-y-2 p-4 sm:p-5"
            id="workflow-edit-controls"
          >
            <h2 className={groupTitle} id="workflow-definition-required">
              Factory definition required
            </h2>
            <p className="type-secondary text-muted">
              {settingsHref
                ? "Publish a factory definition in Runtime & Releases to edit this workflow."
                : "Ask a workspace owner or admin to publish a factory definition in Runtime & Releases."}
            </p>
            {settingsHref ? (
              <ButtonLink className="ui-button ui-button-primary mt-1" href={settingsHref}>
                Open Runtime &amp; Releases
              </ButtonLink>
            ) : null}
            {barMessages}
          </section>
        ) : (
          <PinnedBar>
            <PinnedStatus
              actions={draftActions}
              actionsLabel="Draft actions"
              id="workflow-edit-controls"
              items={statusItems}
            >
              {barMessages}
            </PinnedStatus>
          </PinnedBar>
        )}

        <div className="mt-8 min-w-0 space-y-10">
          {showTemplateRoles && snapshot.template ? (
            <ContentSection
              description="Choose who fills each role, then use the template in the draft."
              headingId="template-roles"
              id="workflow-template-roles"
              number={1}
              title="Template roles"
            >
              <TemplateSetup
                template={snapshot.template}
                choices={choices}
                disabled={readOnly || !!action}
                roles={roles}
                setRoles={setRoles}
                settingsHref={settingsHref}
                loadMore={(catalog) => void loadMoreReferences(catalog)}
                apply={(nextGraph) => {
                  setGraph(nextGraph);
                  setRoles(emptyTemplateRoles);
                  setNodeIndex(0);
                  setEdgeIndex(0);
                  setStepOpen(true);
                  setTransitionOpen(true);
                  setNotice({
                    kind: "status",
                    message: "Template loaded. Save a draft to retain these roles.",
                  });
                  setFocusRequest({ fieldId: workflowFieldId(["nodes", 0, "kind"]) });
                }}
              />
            </ContentSection>
          ) : null}

          <ContentSection
            actions={
              !readOnly && !templateCreatesSteps ? (
                <Button
                  id="workflow-add-step"
                  type="button"
                  className="ui-button"
                  onClick={addStep}
                  disabled={!!action || graph.nodes.length >= 128}
                >
                  Add step
                </Button>
              ) : undefined
            }
            description="What runs, who runs it and who approves. Open a step to change it."
            headingId="workflow-steps-heading"
            id="workflow-steps"
            number={firstNumber + 1}
            title={workflowSectionTitles.steps}
          >
            {templateCreatesSteps ? (
              templateNote
            ) : (
              <div className="ui-sheet min-w-0 overflow-hidden">
                <div className="space-y-2 border-b border-border bg-canvas/50 px-4 py-4 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <h3 className={groupTitle}>Map</h3>
                    <p className="type-annotation text-muted">
                      {graph.nodes.length === 1 ? "1 step" : `${graph.nodes.length} steps`} ·{" "}
                      {graph.edges.length === 1
                        ? "1 transition"
                        : `${graph.edges.length} transitions`}{" "}
                      · choose a step to open it
                    </p>
                  </div>
                  <WorkflowMap
                    graph={graph}
                    names={names}
                    selected={stepOpen ? nodeIndex : null}
                    pick={(index) => {
                      openStep(index);
                      setFocusRequest({ fieldId: `workflow-step-${index}` });
                    }}
                  />
                </div>
                {graph.nodes.length ? (
                  <ol aria-label="Workflow steps" className="divide-y divide-border">
                    {runningOrder.map((index, position) => {
                      const open = stepOpen && index === nodeIndex;
                      const outgoing = graph.edges.filter(
                        ({ from }) => from === graph.nodes[index]?.id,
                      );
                      return (
                        <li key={index} className="min-w-0">
                          <RowHeader
                            id={`workflow-step-${index}`}
                            panelId={`workflow-step-${index}-fields`}
                            open={open}
                            title={`${position + 1}. ${names[index]?.label ?? "Step"}`}
                            detail={stepSummary(graph, index, names)}
                            issues={stepIssues(index)}
                            toggle={() => (open ? setStepOpen(false) : openStep(index))}
                          />
                          {open ? (
                            <div
                              className="min-w-0 space-y-4 px-4 py-4 sm:px-5"
                              id={`workflow-step-${index}-fields`}
                            >
                              <fieldset disabled={readOnly || !!action}>
                                <NodeFields
                                  {...editorProps}
                                  index={index}
                                  choices={choices}
                                  grantsHref={grantsHref}
                                  pickStep={(target) => {
                                    if (target < 0) return;
                                    openStep(target);
                                    setFocusRequest({
                                      fieldId: workflowFieldId(["nodes", target, "kind"]),
                                    });
                                  }}
                                />
                              </fieldset>
                              {!readOnly && stepCatalogs.length ? (
                                <div className="flex flex-wrap gap-2 empty:hidden">
                                  {stepCatalogs
                                    .filter((catalog) => choices.nextCursors[catalog] !== null)
                                    .map((catalog) => (
                                      <Button
                                        key={catalog}
                                        type="button"
                                        className="ui-button"
                                        disabled={!!action}
                                        onClick={() => void loadMoreReferences(catalog)}
                                      >
                                        {action === catalog
                                          ? `Loading ${catalogLabels[catalog]}…`
                                          : `Load more ${catalogLabels[catalog]}`}
                                      </Button>
                                    ))}
                                </div>
                              ) : null}
                              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                                <p className="type-secondary text-muted">
                                  {outgoing.length === 1
                                    ? "Leaves by 1 transition. "
                                    : outgoing.length
                                      ? `Leaves by ${outgoing.length} transitions. `
                                      : "No transitions leave this step. "}
                                  <a
                                    className="text-accent underline underline-offset-2"
                                    href="#workflow-transitions"
                                  >
                                    Edit transitions
                                  </a>
                                </p>
                                {!readOnly ? (
                                  <Button
                                    type="button"
                                    className="ui-button"
                                    disabled={!!action}
                                    onClick={removeStep}
                                  >
                                    Remove step
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="type-secondary px-4 py-4 text-muted sm:px-5">
                    No steps yet. Add a step to start the workflow.
                  </p>
                )}
              </div>
            )}
          </ContentSection>

          <ContentSection
            actions={
              !readOnly && !templateCreatesSteps ? (
                <Button
                  id="workflow-add-transition"
                  type="button"
                  className="ui-button"
                  onClick={addTransition}
                  disabled={!!action || graph.nodes.length < 2 || graph.edges.length >= 512}
                >
                  Add transition
                </Button>
              ) : undefined
            }
            description="Where the workflow starts and how it moves from step to step."
            headingId="workflow-transitions-heading"
            id="workflow-transitions"
            number={firstNumber + 2}
            title={workflowSectionTitles.transitions}
          >
            {templateCreatesSteps ? (
              templateNote
            ) : (
              <div className="ui-sheet min-w-0 overflow-hidden">
                <fieldset className="max-w-md px-4 py-4 sm:px-5" disabled={readOnly || !!action}>
                  <WorkflowOptions
                    label="Entry step"
                    path={["entryNodeId"]}
                    diagnostics={diagnostics}
                    options={names}
                    value={graph.entryNodeId}
                    change={(entryNodeId) => setGraph({ ...graph, entryNodeId })}
                  />
                </fieldset>
                {graph.edges.length ? (
                  <ol
                    aria-label="Workflow transitions"
                    className="divide-y divide-border border-t border-border"
                  >
                    {graph.edges.map((edge, index) => {
                      const open = transitionOpen && index === edgeIndex;
                      return (
                        <li key={index} className="min-w-0">
                          <RowHeader
                            id={`workflow-transition-${index}`}
                            panelId={`workflow-transition-${index}-fields`}
                            open={open}
                            title={transitionTitle(edge)}
                            detail={transitionDetail(edge)}
                            issues={transitionIssues(index)}
                            toggle={() => (open ? setTransitionOpen(false) : openTransition(index))}
                          />
                          {open ? (
                            <div
                              className="min-w-0 space-y-4 px-4 py-4 sm:px-5"
                              id={`workflow-transition-${index}-fields`}
                            >
                              <fieldset disabled={readOnly || !!action}>
                                <EdgeFields {...editorProps} index={index} choices={choices} />
                              </fieldset>
                              {!readOnly ? (
                                <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
                                  <Button
                                    type="button"
                                    className="ui-button"
                                    disabled={!!action}
                                    onClick={removeTransition}
                                  >
                                    Remove transition
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="type-secondary border-t border-border px-4 py-4 text-muted sm:px-5">
                    No transitions yet.
                    {!readOnly && graph.nodes.length < 2 ? " Add a second step first." : null}
                  </p>
                )}
              </div>
            )}
          </ContentSection>

          <ContentSection
            description="The grant this workflow’s agents run under, and how far a session may go."
            headingId="workflow-limits-heading"
            id="workflow-limits"
            number={firstNumber + 3}
            title={workflowSectionTitles.limits}
          >
            {templateCreatesSteps ? (
              templateNote
            ) : (
              <fieldset className="ui-sheet min-w-0 p-4 sm:p-5" disabled={readOnly || !!action}>
                <PolicyFields {...editorProps} choices={choices} grantsHref={grantsHref} />
              </fieldset>
            )}
          </ContentSection>

          <ContentSection
            description="Publishing makes the saved draft available to new sessions. Existing sessions keep the version they started with."
            headingId="workflow-publish-heading"
            id="workflow-publish"
            number={firstNumber + 4}
            title="Publish"
          >
            <div className="ui-sheet min-w-0 divide-y divide-border">
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium text-foreground">
                    {historical
                      ? `Viewing ${selectedRevision ? `draft ${selectedRevision}` : "a saved draft"}`
                      : currentDraftId
                        ? `Saved draft${currentRevision ? ` ${currentRevision}` : ""}`
                        : "No saved draft yet"}
                  </p>
                  <p className="type-secondary text-muted" id="workflow-publish-help">
                    {publishHelp}
                    {!readOnly && publishFix ? (
                      <>
                        {" "}
                        <a
                          className="text-accent underline underline-offset-2"
                          href="#workflow-edit-controls"
                        >
                          {publishFix}
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
                {!readOnly ? (
                  <Button
                    type="button"
                    className={publishReason ? "ui-button" : "ui-button-primary"}
                    disabled={!!action || !!publishReason}
                    aria-describedby="workflow-publish-help workflow-publish-requirements"
                    onClick={() => void run("publish")}
                  >
                    {action === "publish"
                      ? "Publishing…"
                      : `Publish draft${currentRevision ? ` ${currentRevision}` : ""}`}
                  </Button>
                ) : null}
              </div>
              {!historical ? (
                <section
                  aria-labelledby="workflow-publish-requirements-heading"
                  className="space-y-2 p-4 sm:p-5"
                  id="workflow-publish-requirements"
                >
                  <h3 className={groupTitle} id="workflow-publish-requirements-heading">
                    Before publishing
                  </h3>
                  {productDelivery && hasPublishBlockers ? (
                    <div className="grid gap-4 md:grid-cols-2">
                      {runtimeBlockers.length ? (
                        <div className="space-y-1 text-sm">
                          <h4 className="font-medium">Factory setup</h4>
                          <ul className="list-disc space-y-1 ps-5 text-muted">
                            {runtimeBlockers.map(({ code, message }) => (
                              <li key={code}>{message}</li>
                            ))}
                          </ul>
                          {settingsHref ? (
                            <Link
                              className="inline-flex py-1 text-accent underline underline-offset-2"
                              href={settingsHref}
                            >
                              Open Runtime &amp; Releases
                            </Link>
                          ) : (
                            <p className="text-muted">
                              A factory manager can update these settings.
                            </p>
                          )}
                        </div>
                      ) : null}
                      {graphBlockers.length ? (
                        <div className="space-y-1 text-sm">
                          <h4 className="font-medium">Workflow settings</h4>
                          <ul className="list-disc space-y-1 ps-5 text-muted">
                            {graphBlockers.map(({ path, message }) => (
                              <li key={message}>
                                <button
                                  type="button"
                                  className="inline text-left underline underline-offset-2"
                                  onClick={() => focusDiagnostic(path)}
                                  disabled={readOnly || !!action}
                                >
                                  {message}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="type-secondary text-muted">
                      {productDelivery
                        ? `Factory setup and workflow settings are complete${currentRevision ? ` for draft ${currentRevision}` : ""}.`
                        : "Wallie checks the saved draft against the release when you publish."}{" "}
                      {liveNote}
                    </p>
                  )}
                </section>
              ) : null}
            </div>
          </ContentSection>

          {snapshot.recentDrafts.length ? (
            <ContentSection
              description="Saved drafts of this workflow. Viewing one is read-only."
              headingId="recent-drafts-heading"
              id="recent-drafts"
              title="Recent drafts"
            >
              <ListSheet label="Recent drafts">
                {snapshot.recentDrafts.map(({ id, revision }) => (
                  <ListRow
                    key={id}
                    href={pageFor(id)}
                    name={`Draft ${revision}`}
                    status={
                      id === snapshot.publishedDraftId ? (
                        <Status compact value="healthy" label="Published" />
                      ) : id === currentDraftId ? (
                        <Status compact value="not_started" label="Latest saved" />
                      ) : undefined
                    }
                    trailing={id === initial.selectedDraftId ? "Viewing" : undefined}
                  />
                ))}
              </ListSheet>
            </ContentSection>
          ) : null}

          {showDeleteDraft ? (
            <ContentSection
              description="This workflow was never published. Deleting it removes it from this factory."
              headingId="workflow-delete-heading"
              id="workflow-delete"
              title="Delete draft"
            >
              <div className="ui-sheet p-4 sm:p-5">
                <DeleteWorkflowDraftButton
                  displayName={initial.displayName}
                  doneHref={directoryHref}
                  endpoint={endpoint}
                />
              </div>
            </ContentSection>
          ) : null}
        </div>
      </SectionNavLayout>
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent
          title={
            confirmation?.kind === "restore"
              ? "Restore unsaved changes?"
              : confirmation?.kind === "reload"
                ? "Load the latest draft?"
                : "Leave this workflow?"
          }
          description={
            confirmation?.kind === "restore"
              ? recoveryHasOlderHead
                ? "This copy predates the latest draft, publication, or factory definition. Restoring it replaces what’s in the editor, not what’s saved. Review the latest draft first so you don’t overwrite someone else’s changes."
                : dirty
                  ? "The copy will replace the unsaved changes in the editor. You can review and save it as a new draft."
                  : "The copy will replace what’s in the editor. You can review and save it as a new draft."
              : confirmation?.kind === "reload"
                ? hasConflict || unconfirmed
                  ? keptRecovery
                    ? "Loading the latest draft replaces what’s in the editor. Keeping this copy replaces the earlier recovery copy in this tab."
                    : "Loading the latest draft replaces what’s in the editor. Keep a recovery copy in this tab if you want to revisit your changes."
                  : "Loading the latest draft replaces your unsaved changes."
                : "Leaving will discard your unsaved changes."
          }
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!editorTitle.current) return;
            const origin = confirmationOrigin.current;
            confirmationOrigin.current = null;
            if (document.activeElement !== document.body && document.activeElement !== origin)
              return;
            if (origin?.isConnected && !origin.matches(":disabled")) origin.focus();
            else editorTitle.current.focus();
          }}
        >
          <AlertDialogFooter className="flex-wrap">
            <AlertDialogCancel className="ui-button">
              <GlassFill />
              {confirmation?.kind === "restore" ? "Cancel" : "Keep editing"}
            </AlertDialogCancel>
            <AlertDialogAction className="ui-button" onClick={() => confirmDraftAction()}>
              <GlassFill />
              {confirmation?.kind === "restore"
                ? "Restore as unsaved changes"
                : confirmation?.kind === "reload"
                  ? "Discard changes and load latest"
                  : "Discard changes and leave"}
            </AlertDialogAction>
            {confirmation?.kind === "reload" && (hasConflict || unconfirmed) ? (
              <AlertDialogAction
                className="ui-button-primary"
                onClick={() => confirmDraftAction(true)}
              >
                <GlassFill />
                Keep copy and load latest
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageContainer>
  );
}
