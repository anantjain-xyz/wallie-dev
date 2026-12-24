"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { GlassLens } from "@/components/ui/glass-lens";
import { PageContainer, PageHeader, PageSection } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { Tooltip } from "@/components/ui/tooltip";
import { FactoryCapabilityProbe } from "@/features/factory-definition/capability-probe";
import {
  DefinitionGroupHeading,
  DefinitionPanel,
  DefinitionSection,
  DefinitionSectionNav,
  StickyDefinitionBar,
  definitionSectionForField,
  definitionSectionId,
  definitionSections,
  editedDefinitionSections,
  type DefinitionNavGroup,
  type DefinitionNavItem,
  type DefinitionSectionKey,
} from "@/features/factory-definition/definition-sections";
import { DraftConflictReview } from "@/features/factory-definition/draft-conflict-review";
import {
  sameDefinitionValue,
  type DraftInput,
  type DraftReviewValue,
} from "@/features/factory-definition/draft-review";
import { FactoryExecutionProfilePanel } from "@/features/factory-definition/execution-profile-panel";
import {
  draftSavedSchema,
  factoryEditorPost,
  FactoryEditorRequestError,
  fetchFactoryEditor,
  isFactoryWriteRejection,
  type EditorDiagnostic,
  type FactoryEditorHistory,
} from "@/features/factory-definition/editor-requests";
import { CandidateTestPanel } from "@/features/factory-definition/candidate-test-panel";
import {
  FactoryDefinitionSwitch,
  type FactoryDefinitionSelection,
} from "@/features/factory-definition/factory-definition-switch";
import { FactorySetupPanel } from "@/features/factory-definition/factory-setup-panel";
import { FactoryMcpManifestInspector } from "@/features/factory-definition/mcp-manifest-inspector";
import { useNamedReferences } from "@/features/factory-definition/named-references";
import {
  PublishReview,
  StagedPolicyRequirements,
  type PublishTarget,
} from "@/features/factory-definition/publish-review";
import { FactoryRevisionHistory } from "@/features/factory-definition/revision-history";
import {
  ReviewedRoutingActivation,
  type ReviewedRoutingActivationTarget,
} from "@/features/factory-definition/reviewed-routing-activation";
import { RoutingDraftEvidencePanel } from "@/features/factory-definition/routing-draft-evidence";
import { FactoryRoutingPreview } from "@/features/factory-definition/routing-preview";
import { RoutingQualificationNotice } from "@/features/factory-definition/routing-qualification-notice";
import { FactoryScorerBindings } from "@/features/factory-definition/scorer-bindings";
import { FactorySemanticDiff } from "@/features/factory-definition/semantic-diff";
import { ServiceCredentialsPanel } from "@/features/factory-definition/service-credentials-panel";
import {
  StructuredFactoryDefinitionEditor,
  withImplementationAgent,
} from "@/features/factory-definition/structured-editor";
import { publishBadge, publishReadiness } from "@/features/factory-definition/publish-readiness";
import { useCandidateTests } from "@/features/factory-definition/use-candidate-tests";
import { validationField } from "@/features/factory-definition/validation-fields";
import { notifySessionRepositoriesChanged } from "@/features/sessions/session-repository-cache-events";
import type { CapabilityRepository } from "@/features/settings/sandbox-capability-section";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { parseOpenCodeModelId } from "@/lib/agent-config/contracts";
import type { ContextDocumentReference } from "@/lib/factory-context/contracts";
import {
  factoryEditorActivationSchema,
  factoryEditorDocumentResponseSchema,
  factoryEditorHistoryResponseSchema,
  factoryEditorPreviewResponseSchema,
  factoryEditorSnapshotResponseSchema,
  type FactoryEditorActivation,
  type FactoryEditorContent,
  type FactoryEditorDocument,
  type FactoryEditorSnapshot,
} from "@/lib/factory-definitions/editor-contracts";
import { definitionReferencePins } from "@/lib/factory-definitions/named-reference-contracts";
import { parseFactoryDefinitionJson } from "@/lib/factory-definitions/parse-json";
import { compareFactoryDefinitions } from "@/lib/factory-definitions/semantic-diff";
import { pipelineNameSchema } from "@/lib/factory-definitions/settings-contracts";
import {
  FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
  MAX_FACTORY_SCORER_REVISIONS,
  serialFactoryDefinitionSchema,
  type SerialFactoryDefinition,
} from "@/lib/factory-definitions/schema";
import {
  factorySetupMutationResponseSchema,
  type FactorySetupAction,
} from "@/lib/factory-definitions/setup-contracts";
import { serialFactorySetupBlockers } from "@/lib/factory-definitions/setup-readiness";
import type { FactorySecretBindingScope } from "@/lib/factory-secret-bindings/contracts";
import type { RoutingCanarySelection } from "@/lib/model-routing/canary-contracts";
import {
  factorySettingsPath,
  workspaceAnalyticsPath,
  workspaceAgentsPath,
  workspaceBenchmarksPath,
  workspaceContextPath,
  workspaceFactoryDefinitionPath,
  workspaceGovernancePath,
  workspaceIntegrationsPath,
} from "@/lib/routes";

type AgentSelection = { agentId: string; promptRevisionId: string };
type Selection = (
  | { revision: string; activation?: number; restoreFrom?: number }
  | { draft: string; reviewActivation?: number }
) & {
  test?: string;
  capabilityRepository?: string;
};
type Edit = {
  input: DraftInput;
  original: SerialFactoryDefinition;
  originalPipelineName?: string;
  pipelineRename?: { pipelineId: string; name: string };
  activationNumber: number;
  draftId: string | null;
};
const recoverableEdits = new Map<string, Edit>();
type Operation =
  | "reload"
  | "check-write"
  | "preview"
  | "save"
  | "publish"
  | "activate-routing"
  | "select"
  | "history"
  | "rollback"
  | "setup";
type ActivationOperation = "publish" | "activate-routing" | "rollback";
type EditorWorkspace = { snapshot: FactoryEditorSnapshot; history: FactoryEditorHistory };
type VerifiedWrite = string | { text: string; currentDraftId: string };
type WriteRecovery = {
  message: FlashMessage;
  atDraft: boolean;
  refreshRepositories: boolean;
  submittedEdit?: Edit;
  checked?: boolean;
  verify: (current: EditorWorkspace) => Promise<VerifiedWrite | null>;
};
type ActivationReceipt = { revisionId: string; activationNumber: number; id?: string };

const activationSavedSchema = z.object({ activation: factoryEditorActivationSchema });
const publishedSnapshotSchema = z.object({
  snapshot: z.object({
    activationNumber: z.number().int().positive(),
    published: z.object({ id: z.string().uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
  }),
});
const setupAuditSchema = z.object({
  events: z.array(
    z.object({
      action: z.string(),
      detail: z
        .object({
          previousRepositoryId: z.string().uuid().optional(),
          repositoryId: z.string().uuid().optional(),
        })
        .nullish(),
    }),
  ),
});

function sourceText(source: SerialFactoryDefinition) {
  return JSON.stringify(source, null, 2);
}

function workingSource(snapshot: FactoryEditorSnapshot) {
  return (snapshot.draft ?? snapshot.published ?? snapshot.baseline)?.source;
}

function credentialScopeFrom(
  target: FactoryEditorDocument | null | undefined,
): FactorySecretBindingScope | null {
  const definition = target?.bundle;
  if (!definition?.executionGrant || !definition.implementationAgent) return null;
  const { provider, model } = definition.agent;
  const scope = {
    bindingId: definition.credentialBindingId,
    grantId: definition.executionGrant.id,
    grantVersion: definition.executionGrant.version,
    agentId: definition.implementationAgent.agentId,
  };
  // Pi runs only with personal credentials, so it has no service binding scope.
  if (provider === "pi") return null;
  if (provider !== "opencode") return { ...scope, provider };
  const parsed = parseOpenCodeModelId(model);
  return parsed ? { ...scope, provider, openCodeProviderId: parsed.providerId } : null;
}

function editFrom(
  snapshot: FactoryEditorSnapshot,
  mode: DraftInput["kind"] = "structured",
  initialAgent?: AgentSelection,
  initialScorerRevisionId?: string,
): Edit | null {
  const document = snapshot.draft ?? snapshot.published;
  const original = workingSource(snapshot);
  if (!original) return null;
  let value = { ...original };
  if (initialAgent) {
    value = withImplementationAgent(
      value,
      initialAgent.promptRevisionId,
      document?.bundle.implementationAgent?.agentId,
      initialAgent.agentId,
    );
  }
  const scorerRevisionIds =
    value.schemaVersion === FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION
      ? value.scorerRevisionIds
      : [];
  if (
    initialScorerRevisionId &&
    !scorerRevisionIds.includes(initialScorerRevisionId) &&
    scorerRevisionIds.length < MAX_FACTORY_SCORER_REVISIONS
  ) {
    value = {
      ...value,
      schemaVersion: FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
      scorerRevisionIds: [...scorerRevisionIds, initialScorerRevisionId],
    };
  }
  return {
    original,
    originalPipelineName: snapshot.pipeline?.name,
    input:
      mode === "structured"
        ? { kind: "structured", value }
        : { kind: "json", text: sourceText(value) },
    activationNumber: snapshot.activationNumber,
    draftId: snapshot.draft?.id ?? null,
  };
}

function editChanged(edit: Edit) {
  if (edit.pipelineRename) return true;
  return edit.input.kind === "structured"
    ? sourceText(edit.input.value) !== sourceText(edit.original)
    : edit.input.text !== sourceText(edit.original);
}

function checkedPipelineRename(edit: Edit) {
  const rename = edit.pipelineRename;
  if (!rename) return undefined;
  const name = pipelineNameSchema.safeParse(rename.name);
  if (!name.success) {
    throw new FactoryEditorRequestError("Correct the pipeline name.", 422, [
      { path: ["pipelineName"], message: name.error.issues[0].message },
    ]);
  }
  return { ...rename, name: name.data };
}

function expectedVersion(edit: Edit) {
  return {
    expectedActivationNumber: edit.activationNumber,
    expectedDraftId: edit.draftId,
  };
}

function readDefinition(
  endpoint: string,
  selection: Selection,
  signal?: AbortSignal,
  includeActivationEvidence = false,
) {
  const query = new URLSearchParams(
    "revision" in selection ? [["revisionId", selection.revision]] : [["draftId", selection.draft]],
  );
  if ("revision" in selection && selection.activation) {
    query.set("activationNumber", String(selection.activation));
    if (includeActivationEvidence) query.set("includeActivationEvidence", "true");
  }
  return fetchFactoryEditor(`${endpoint}?${query}`, factoryEditorDocumentResponseSchema, {
    signal,
  }).then(({ document }) => document);
}

function errorText(error: unknown) {
  if (!isFactoryWriteRejection(error)) return "Couldn’t load the definition data. Try again.";
  if (error.status === 409)
    return "The saved draft or release changed. Reload the definition before trying again.";
  if (error.status === 403) return "A workspace owner or admin can change this definition.";
  if (error.status === 422) return error.message;
  if (error.status === 404) return "This definition record is unavailable.";
  return "Couldn’t open this definition. Check your access and try again.";
}

function revealDefinitionControl(element: HTMLElement) {
  for (
    let disclosure = element.parentElement?.closest("details");
    disclosure;
    disclosure = disclosure.parentElement?.closest("details")
  ) {
    disclosure.open = true;
  }
}

export function FactoryDefinitionEditor({
  contextProposal,
  invalidContextProposal,
  factoryId,
  factoryName,
  factorySelection,
  initialAgent,
  initialScorerRevisionId,
  workspaceId,
  workspaceSlug,
  selection,
  repositories: initialRepositories,
  recoveryKey,
}: {
  contextProposal?: ContextDocumentReference;
  invalidContextProposal?: boolean;
  factoryId?: string;
  factoryName?: string;
  factorySelection?: FactoryDefinitionSelection;
  initialAgent?: AgentSelection;
  initialScorerRevisionId?: string;
  workspaceId: string;
  workspaceSlug: string;
  selection: Selection | null;
  repositories: readonly CapabilityRepository[];
  recoveryKey?: string;
}) {
  const api = factoryId
    ? `/api/workspaces/${workspaceId}/factories/${factoryId}/definition`
    : `/api/workspaces/${workspaceId}/factory-definition`;
  const initialAgentId = initialAgent?.agentId;
  const initialPromptRevisionId = initialAgent?.promptRevisionId;
  const editorApi = `${api}/editor`;
  const [snapshot, setSnapshot] = useState<FactoryEditorSnapshot | null>(null);
  const [writeRecovery, setWriteRecovery] = useState<WriteRecovery | null>(null);
  const setupRepositories = snapshot?.setup?.repositories;
  const repositories = useMemo(
    () => setupRepositories?.map((repo) => ({ ...repo, isArchived: false })) ?? initialRepositories,
    [initialRepositories, setupRepositories],
  );
  const [history, setHistory] = useState<FactoryEditorHistory | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [selected, setSelected] = useState<FactoryEditorDocument | null>(null);
  const [selectionFailed, setSelectionFailed] = useState<string | null>(null);
  const [preview, setPreview] = useState<FactoryEditorContent | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const [loading, setLoading] = useState(true);
  const [conflict, setConflict] = useState(false);
  const [{ message: feedback, atDraft: feedbackAtDraft }, setFeedbackState] = useState<{
    message: FlashMessage | null;
    atDraft: boolean;
  }>({ message: null, atDraft: false });
  const setFeedback = useCallback((message: FlashMessage | null, atDraft = false) => {
    setFeedbackState({ message, atDraft });
  }, []);
  const draftFeedbackRef = useRef<HTMLDivElement>(null);
  const writeStatusRef = useRef<HTMLDivElement>(null);
  const [diagnostics, setDiagnostics] = useState<EditorDiagnostic[]>([]);
  const [releaseSandbox, setReleaseSandbox] = useState<{
    target: string;
    current: boolean | null;
  } | null>(null);
  const [profileRefresh, setProfileRefresh] = useState(0);
  const refreshProfile = useCallback(() => setProfileRefresh((value) => value + 1), []);
  const refreshDraftTestsAfterCheck = useRef<() => void>(() => undefined);
  const refreshProfileAfterCheck = useCallback(
    (check: { status: string }) => {
      if (check.status === "running") return;
      refreshProfile();
      // A finished sandbox check changes what Publish says without waiting for the next poll.
      refreshDraftTestsAfterCheck.current();
    },
    [refreshProfile],
  );
  const inFlight = useRef(false);
  const selectionRequest = useRef<AbortController | null>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  const conflictReloadRef = useRef<HTMLButtonElement>(null);
  const editControlsRef = useRef<HTMLDivElement>(null);
  const scrolledSelectionUrl = useRef<string | null>(null);
  const nextSetupFocus = useRef<string | null>(null);
  const dirty = edit ? editChanged(edit) : false;
  const latestSource = snapshot ? workingSource(snapshot) : undefined;
  const capabilityRepository = selection?.capabilityRepository;
  const latestPipelineName = snapshot?.pipeline?.name;
  const latestReviewValue = useMemo(
    () => latestSource && { source: latestSource, pipelineName: latestPipelineName },
    [latestPipelineName, latestSource],
  );
  const stale =
    edit !== null &&
    snapshot !== null &&
    (edit.activationNumber !== snapshot.activationNumber ||
      edit.draftId !== (snapshot.draft?.id ?? null) ||
      (!edit.draftId &&
        edit.activationNumber === 0 &&
        (!sameDefinitionValue(edit.original, latestSource) ||
          edit.originalPipelineName !== latestPipelineName)));
  const busy = loading || pending !== null;
  const locked = busy || conflict || stale || Boolean(writeRecovery);
  const conflictReason = writeRecovery
    ? "Check the last change before testing."
    : stale
      ? "Review the latest definition before testing."
      : conflict
        ? "Reload the definition before testing."
        : null;
  const selectedRevision = selected?.kind === "revision" ? selected.id : null;
  const selectedActivationNumber =
    selected?.activationNumber ??
    history?.activations.find(({ revisionId }) => revisionId === selectedRevision)
      ?.activationNumber;
  const draft = snapshot?.draft ?? null;
  const draftRename =
    draft?.pipelineName !== snapshot?.pipeline?.liveName ? draft?.pipelineName : undefined;
  const previewName = edit?.pipelineRename?.name.trim() ?? edit?.originalPipelineName;
  const previewRename =
    preview &&
    preview.bundle.pipelineId === snapshot?.pipeline?.id &&
    previewName !== snapshot.pipeline.liveName
      ? previewName
      : undefined;
  const emptyPipeline = edit
    ? edit.input.kind === "structured"
      ? !edit.input.value.stages.length
      : !dirty && !edit.original.stages.length
    : false;
  const namedReferences = useNamedReferences(
    factoryId && snapshot && !capabilityRepository ? `${editorApi}/references` : null,
    JSON.stringify(
      definitionReferencePins(
        [
          snapshot?.published?.source,
          draft?.source,
          selected?.source,
          preview?.source,
          edit?.input.kind === "structured" ? edit.input.value : undefined,
        ],
        contextProposal?.revisionId,
      ),
    ),
  );
  const diffOptions = { references: namedReferences.options, repositories };
  const routingDraftReceipts = (selected ?? draft)?.routingDraftReceipts ?? [];
  const selectedMatchesDraft =
    draft !== null && selected?.kind === "draft" && selected.id === draft.id;
  const historyCandidate = selectedMatchesDraft ? null : selected;
  const isRollbackCandidate = Boolean(
    selectedActivationNumber && snapshot?.published && selectedRevision !== snapshot.published.id,
  );
  const activationNumber = snapshot?.activationNumber ?? 0;
  const requestedDraft = selection && "draft" in selection ? selection.draft : null;
  const requestedRevision = selection && "revision" in selection ? selection.revision : null;
  const reviewActivation =
    selection && "draft" in selection ? selection.reviewActivation : undefined;
  const reviewMatches =
    reviewActivation === undefined ||
    (snapshot?.activationNumber === reviewActivation && draft?.id === requestedDraft);
  const showEditor = !capabilityRepository && reviewMatches;
  const requestedActivation =
    selection && "revision" in selection ? selection.activation : undefined;
  const requestedRestoreFrom =
    selection && "revision" in selection ? selection.restoreFrom : undefined;
  const linkedTarget = useMemo<Selection | null>(
    () =>
      requestedRevision
        ? { revision: requestedRevision, activation: requestedActivation }
        : requestedDraft && reviewActivation === undefined
          ? { draft: requestedDraft }
          : null,
    [requestedActivation, requestedDraft, requestedRevision, reviewActivation],
  );
  const restoreHeadChanged =
    snapshot !== null &&
    requestedRestoreFrom !== undefined &&
    requestedRestoreFrom !== activationNumber;
  const restoreConflict = restoreHeadChanged
    ? "The rollback link is stale. Return to the proposal to review the current release."
    : null;
  const draftTests = useCandidateTests({
    api,
    target: showEditor ? draft : null,
    activationNumber,
    active: true,
    initialTestId: draft && draft.id === requestedDraft ? selection?.test : undefined,
  });
  const reviewedRoutingTest = draftTests.passingTest;
  const revisionTests = useCandidateTests({
    api,
    target: capabilityRepository ? null : historyCandidate,
    activationNumber,
    active: isRollbackCandidate,
    initialTestId:
      historyCandidate && historyCandidate.id === (requestedRevision ?? requestedDraft)
        ? selection?.test
        : undefined,
  });
  const linkedCapability =
    (selected?.kind === "draft" && selected.id === requestedDraft) ||
    (selected?.kind === "revision" && selected.id === requestedRevision)
      ? selected
      : null;
  const capabilityTarget = capabilityRepository
    ? linkedCapability
    : (selected ?? snapshot?.draft ?? snapshot?.published);
  const capabilityUnavailable =
    Boolean(capabilityRepository) &&
    !loading &&
    (!snapshot || selectionFailed === (requestedDraft ?? requestedRevision));
  const refreshDraftTests = draftTests.refresh;
  useEffect(() => {
    refreshDraftTestsAfterCheck.current = refreshDraftTests;
  }, [refreshDraftTests]);
  const refreshRevisionTests = revisionTests.refresh;
  const capabilityFeedback = useCallback(
    (message: FlashMessage) => {
      setFeedback(message);
      if (message.kind === "success") {
        refreshDraftTests();
        refreshRevisionTests();
      }
    },
    [refreshDraftTests, refreshRevisionTests, setFeedback],
  );
  const manifestTarget = preview ?? capabilityTarget;
  const manifestTargetLabel = preview
    ? "Validated edit"
    : capabilityTarget?.kind === "draft"
      ? "Saved draft"
      : selected
        ? "Selected revision"
        : "Current release";
  const credentialScope = credentialScopeFrom(capabilityTarget);
  const workingTarget = snapshot?.draft ?? snapshot?.published;
  // The release steps always check the working target. A different definition picked from
  // history gets its own checks beside its configuration tests.
  const selectionChecksTarget =
    historyCandidate && historyCandidate.id !== workingTarget?.id ? historyCandidate : null;
  const workingTargetKey = workingTarget ? `${workingTarget.kind}:${workingTarget.id}` : null;
  const reportReleaseSandbox = useCallback(
    (current: boolean | null) => {
      if (!workingTargetKey) return;
      setReleaseSandbox((previous) =>
        previous?.target === workingTargetKey && previous.current === current
          ? previous
          : { target: workingTargetKey, current },
      );
    },
    [workingTargetKey],
  );
  const releaseSandboxCurrent =
    releaseSandbox?.target === workingTargetKey ? releaseSandbox.current : null;
  // Publish is the one place that says why the saved draft can't be published yet.
  const readiness = publishReadiness({
    writeRecovery: Boolean(writeRecovery),
    conflict: conflict || stale,
    dirty,
    busy,
    sandboxCurrent: workingTarget?.kind === "draft" ? releaseSandboxCurrent : null,
    activationNumber,
    tests: { ...draftTests.panel, eligible: draftTests.eligible },
  });
  const canUseCredentialBinding =
    Boolean(edit && workingTarget && workingTarget.id === capabilityTarget?.id) &&
    !locked &&
    !dirty;
  const useHistoricalTestAnchor =
    requestedRestoreFrom !== undefined || Boolean(historyCandidate && selection?.test);
  const anchorCandidate = useHistoricalTestAnchor ? historyCandidate : (draft ?? historyCandidate);
  const anchorReady =
    Boolean(anchorCandidate) &&
    (!selection?.test || anchorCandidate?.id === (requestedRevision ?? requestedDraft));
  const showHistory = !snapshot?.setup || Boolean(history?.activations.length || selection);

  const loadSelection = useCallback(
    async (target: Selection | null, manualActivation?: number) => {
      selectionRequest.current?.abort();
      const controller = new AbortController();
      selectionRequest.current = controller;
      const { signal } = controller;
      const targetId = target && ("draft" in target ? target.draft : target.revision);
      setSelectionFailed(null);
      try {
        const document = await (target ? readDefinition(editorApi, target, signal) : null);
        if (signal.aborted) return;
        if (
          target &&
          (document?.id !== targetId ||
            document.kind !== ("draft" in target ? "draft" : "revision"))
        ) {
          throw new Error("Definition does not match the requested record.");
        }
        if (document && manualActivation !== undefined) {
          setSelected({ ...document, activationNumber: manualActivation });
          setPreview(null);
        } else {
          setSelected(document);
        }
      } catch (error) {
        if (!signal.aborted) {
          setSelectionFailed(targetId);
          throw error;
        }
      }
    },
    [editorApi],
  );

  useEffect(() => () => selectionRequest.current?.abort(), []);

  useEffect(() => {
    if (!dirty) return;
    const preserveEdit = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", preserveEdit);
    return () => window.removeEventListener("beforeunload", preserveEdit);
  }, [dirty]);

  useEffect(() => {
    if (!recoveryKey || !snapshot) return;
    if (dirty && edit) recoverableEdits.set(recoveryKey, edit);
    else recoverableEdits.delete(recoveryKey);
  }, [dirty, edit, recoveryKey, snapshot]);

  useEffect(() => {
    if (conflict && !busy) conflictReloadRef.current?.focus();
  }, [busy, conflict]);

  useEffect(() => {
    if (!busy && !conflict && feedbackAtDraft && feedback?.kind === "error")
      draftFeedbackRef.current?.focus();
  }, [busy, conflict, feedback, feedbackAtDraft]);

  useEffect(() => {
    if (!busy && writeRecovery && !writeRecovery.checked) writeStatusRef.current?.focus();
  }, [busy, writeRecovery]);

  useEffect(() => {
    if (busy || !nextSetupFocus.current) return;
    document.getElementById(nextSetupFocus.current)?.focus();
    nextSetupFocus.current = null;
  }, [busy]);

  useEffect(() => {
    const { hash, href } = window.location;
    const candidateAnchor = anchorReady && hash === "#candidate-tests";
    const rollbackAnchor =
      hash === "#revision-history" &&
      requestedActivation !== undefined &&
      requestedActivation === selected?.activationNumber;
    const contextAnchor = Boolean(
      contextProposal && snapshot && hash === "#definition-context-documents",
    );
    const setupAnchor =
      snapshot && (hash === "#factory-setup" || hash === "#definition-field-stages");
    const runtimeAnchor = snapshot && hash === "#definition-runtime";
    const handoffAnchor =
      !loading &&
      ((reviewActivation !== undefined && hash === "#candidate-tests") ||
        (capabilityRepository &&
          hash === "#capability-check" &&
          (linkedCapability || capabilityUnavailable)));
    if (
      (!candidateAnchor &&
        !rollbackAnchor &&
        !contextAnchor &&
        !setupAnchor &&
        !runtimeAnchor &&
        !handoffAnchor) ||
      scrolledSelectionUrl.current === href
    )
      return;
    const anchor =
      document.getElementById(hash.slice(1)) ??
      (runtimeAnchor ? document.getElementById("definition-edit-controls") : null) ??
      (runtimeAnchor || hash === "#definition-field-stages"
        ? document.getElementById("factory-setup")
        : null);
    if (!anchor) return;
    revealDefinitionControl(anchor);
    anchor.scrollIntoView?.({ block: "start" });
    if (contextAnchor || runtimeAnchor || handoffAnchor) anchor.focus({ preventScroll: true });
    scrolledSelectionUrl.current = href;
  }, [
    anchorReady,
    capabilityRepository,
    capabilityUnavailable,
    contextProposal,
    linkedCapability,
    loading,
    requestedActivation,
    reviewActivation,
    selected?.activationNumber,
    selection?.test,
    snapshot,
  ]);

  const loadWorkspace = useCallback(
    async (signal?: AbortSignal) => {
      const readSnapshot = () =>
        fetchFactoryEditor(editorApi, factoryEditorSnapshotResponseSchema, { signal }).then(
          ({ snapshot }) => snapshot,
        );
      const readHistory = () =>
        fetchFactoryEditor(api, factoryEditorHistoryResponseSchema, { signal });
      let [snapshot, history] = await Promise.all([readSnapshot(), readHistory()]);
      const historyHead = history.currentActivation?.activationNumber ?? 0;
      if (historyHead > snapshot.activationNumber) snapshot = await readSnapshot();
      else if (historyHead < snapshot.activationNumber) history = await readHistory();
      if (
        (history.currentActivation?.activationNumber ?? 0) !== snapshot.activationNumber ||
        history.currentActivation?.revisionId !== snapshot.published?.id
      )
        throw new Error("Definition changed during read.");
      return { snapshot, history };
    },
    [api, editorApi],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const current = await loadWorkspace(signal);
        if (signal.aborted) return;
        setSnapshot(current.snapshot);
        setHistory(current.history);
        const recovered = recoveryKey ? recoverableEdits.get(recoveryKey) : undefined;
        setEdit(
          recovered ??
            editFrom(
              current.snapshot,
              "structured",
              initialAgentId && initialPromptRevisionId
                ? { agentId: initialAgentId, promptRevisionId: initialPromptRevisionId }
                : undefined,
              initialScorerRevisionId,
            ),
        );
        if (recovered) {
          setFeedback({ kind: "info", text: "Your unsaved edits from this tab were restored." });
        }
      } catch (error) {
        if (!signal.aborted) setFeedback({ kind: "error", text: errorText(error) });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [
    initialAgentId,
    initialPromptRevisionId,
    initialScorerRevisionId,
    loadWorkspace,
    recoveryKey,
    setFeedback,
  ]);

  useEffect(() => {
    void loadSelection(linkedTarget).catch((error: unknown) => {
      if (!capabilityRepository) setFeedback({ kind: "error", text: errorText(error) });
    });
  }, [capabilityRepository, linkedTarget, loadSelection, setFeedback]);

  async function run(operation: Operation, task: () => Promise<void>) {
    if (inFlight.current || loading) return;
    inFlight.current = true;
    setPending(operation);
    setFeedback(null);
    setDiagnostics([]);
    try {
      await task();
    } catch (error) {
      if (error instanceof FactoryEditorRequestError) {
        if (error.status === 409) {
          setConflict(true);
          setPreview(null);
        }
        setDiagnostics(error.diagnostics);
      }
      setFeedback(
        { kind: "error", text: errorText(error) },
        operation === "preview" || operation === "save",
      );
      return error instanceof FactoryEditorRequestError
        ? new FactoryEditorRequestError(errorText(error), error.status, error.diagnostics)
        : new Error(errorText(error));
    } finally {
      inFlight.current = false;
      setPending(null);
    }
    return undefined;
  }

  function replaceInput(input: DraftInput) {
    setEdit((current) =>
      current
        ? {
            ...current,
            input,
            pipelineRename:
              input.kind === "structured" &&
              input.value.pipeline !== current.pipelineRename?.pipelineId
                ? undefined
                : current.pipelineRename,
          }
        : current,
    );
    setPreview(null);
    setDiagnostics([]);
    setFeedback(null);
  }

  function renamePipeline(name: string | undefined) {
    setEdit((current) =>
      current
        ? {
            ...current,
            pipelineRename:
              name !== undefined && name !== current.originalPipelineName && snapshot?.pipeline
                ? { pipelineId: snapshot.pipeline.id, name }
                : undefined,
          }
        : current,
    );
    setPreview(null);
    setDiagnostics([]);
    setFeedback(null);
  }

  async function reload() {
    await run("reload", async () => {
      const currentTarget = selected
        ? selected.kind === "draft"
          ? { draft: selected.id }
          : { revision: selected.id, activation: selectedActivationNumber }
        : null;
      const selectionAtStart = selectionRequest.current;
      const current = await loadWorkspace();
      setSnapshot(current.snapshot);
      setHistory(current.history);
      setPreview(null);
      setConflict(false);
      if (!dirty) setEdit(editFrom(current.snapshot, edit?.input.kind));
      namedReferences.retry();
      draftTests.refresh();
      revisionTests.refresh();
      refreshProfile();
      if (capabilityRepository && selectionRequest.current === selectionAtStart) {
        await loadSelection(linkedTarget);
      } else if (currentTarget && selectionRequest.current === selectionAtStart) {
        const signal = selectionAtStart?.signal;
        try {
          const refreshed = await readDefinition(editorApi, currentTarget, signal);
          if (!signal?.aborted)
            setSelected((current) => (current === selected ? refreshed : current));
        } catch (error) {
          if (!signal?.aborted) throw error;
        }
      }
      if (writeRecovery?.checked) {
        setWriteRecovery(null);
        setFeedback(
          {
            kind: "info",
            text: "Latest definition loaded. The earlier change is still unconfirmed.",
          },
          writeRecovery.atDraft,
        );
      }
    });
  }

  async function compile(current: Edit) {
    const rename = checkedPipelineRename(current);
    const { content } = await fetchFactoryEditor(
      editorApi,
      factoryEditorPreviewResponseSchema,
      factoryEditorPost({ ...expectedVersion(current), source: current.input }),
    );
    if (rename && content.bundle.pipelineId !== rename.pipelineId) {
      throw new FactoryEditorRequestError(
        "The new name belongs to a different pipeline. Switch back or clear the rename.",
        422,
        [],
      );
    }
    return content;
  }

  async function changeMode(mode: DraftInput["kind"]) {
    if (!edit || edit.input.kind === mode) return;
    if (edit.input.kind === "structured") {
      replaceInput({ kind: "json", text: sourceText(edit.input.value) });
      return;
    }
    if (!dirty && !edit.original.stages.length) {
      replaceInput({ kind: "structured", value: edit.original });
      return;
    }
    await run("preview", async () => {
      const content = await compile(edit);
      setEdit({ ...edit, input: { kind: "structured", value: content.source } });
      setPreview(content);
    });
  }

  async function validate() {
    if (!edit || locked) return;
    await run("preview", async () => {
      setPreview(await compile(edit));
      setFeedback({ kind: "success", text: "Validation passed. No changes were saved." }, true);
    });
  }

  async function runWrite<Receipt>({
    operation,
    commit,
    accept,
    verify,
    acknowledged,
    unconfirmed = "Couldn’t confirm this change. Check its status before trying again.",
  }: {
    operation: "save" | "setup" | ActivationOperation;
    commit: () => Promise<Receipt>;
    accept: (receipt: Receipt) => Promise<void>;
    verify: (
      current: EditorWorkspace,
      receipt: Receipt | undefined,
    ) => Promise<VerifiedWrite | null> | VerifiedWrite | null;
    acknowledged: string;
    unconfirmed?: string;
  }) {
    return run(operation, async () => {
      let receipt: Receipt | undefined;
      try {
        receipt = await commit();
      } catch (failure) {
        if (isFactoryWriteRejection(failure)) throw failure;
      }
      if (receipt !== undefined) {
        const read = await accept(receipt).then(
          () => true,
          () => false,
        );
        if (read) return;
      }
      setWriteRecovery({
        atDraft: operation !== "setup",
        refreshRepositories: operation !== "save",
        submittedEdit: operation === "save" ? (edit ?? undefined) : undefined,
        message: { kind: "info", text: receipt === undefined ? unconfirmed : acknowledged },
        verify: async (current) => verify(current, receipt),
      });
    });
  }

  async function checkWrite() {
    if (!writeRecovery) return;
    await run("check-write", async () => {
      try {
        const current = await loadWorkspace();
        const verified = await writeRecovery.verify(current).catch(() => null);
        setSnapshot(current.snapshot);
        setHistory(current.history);
        setPreview(null);
        const sameSavedInput =
          !!verified &&
          typeof verified !== "string" &&
          verified.currentDraftId === current.snapshot.draft?.id &&
          sameDefinitionValue(edit, writeRecovery.submittedEdit);
        if (!dirty || sameSavedInput) setEdit(editFrom(current.snapshot, edit?.input.kind));
        refreshProfile();
        if (verified) {
          setWriteRecovery(null);
          setFeedback(
            { kind: "success", text: typeof verified === "string" ? verified : verified.text },
            writeRecovery.atDraft,
          );
          if (writeRecovery.refreshRepositories) notifySessionRepositoriesChanged(workspaceId);
        } else {
          setWriteRecovery({
            ...writeRecovery,
            checked: true,
            message: {
              kind: "info",
              text: "The latest definition is shown. The exact result is still unconfirmed. Review it before deciding whether to try again.",
            },
          });
        }
      } catch {
        setWriteRecovery({
          ...writeRecovery,
          message: {
            kind: "error",
            text: "Couldn’t check this change. Your edits are still here. Try checking again.",
          },
        });
      }
    });
  }

  async function save() {
    if (!edit || !snapshot || locked) return;
    const submitted = edit;
    const savedText = "Draft saved. The release hasn’t changed.";
    await runWrite({
      operation: "save",
      async commit() {
        const { draft } = await fetchFactoryEditor(
          api,
          draftSavedSchema,
          factoryEditorPost({
            action: "draft",
            ...expectedVersion(edit),
            source: edit.input,
            pipelineRename: checkedPipelineRename(edit),
          }),
        );
        if (draft.baseActivationNumber !== edit.activationNumber)
          throw new Error("Unexpected draft receipt.");
        return draft;
      },
      async accept(receipt) {
        const current = await loadWorkspace();
        const verified = await verifySave(current, receipt);
        if (!verified) throw new Error("Unexpected saved draft.");
        setSnapshot(current.snapshot);
        setHistory(current.history);
        setEdit(editFrom(current.snapshot, edit.input.kind));
        setPreview(null);
        setFeedback(
          { kind: "success", text: typeof verified === "string" ? verified : verified.text },
          true,
        );
      },
      verify: verifySave,
      acknowledged: "Draft saved. Check the saved revision before continuing.",
    });

    async function verifySave(
      current: EditorWorkspace,
      receipt: z.output<typeof draftSavedSchema>["draft"] | undefined,
    ): Promise<VerifiedWrite | null> {
      const latest = current.snapshot.draft;
      const sameBase = current.snapshot.activationNumber === submitted.activationNumber;
      const expectedName = submitted.pipelineRename?.name.trim();
      if (receipt) {
        const saved =
          latest?.id === receipt.id
            ? latest
            : await readDefinition(editorApi, { draft: receipt.id });
        if (
          saved.id !== receipt.id ||
          saved.kind !== "draft" ||
          saved.digest !== receipt.canonicalDigest ||
          (expectedName !== undefined && saved.pipelineName !== expectedName)
        )
          return null;
        return latest?.id === saved.id && sameBase
          ? { text: savedText, currentDraftId: saved.id }
          : "Draft saved. The current draft or release has changed since then.";
      }
      if (
        !latest ||
        latest.id === submitted.draftId ||
        !sameBase ||
        (expectedName !== undefined && latest.pipelineName !== expectedName)
      )
        return null;
      const raw =
        submitted.input.kind === "structured"
          ? { ok: true, value: submitted.input.value }
          : parseFactoryDefinitionJson(submitted.input.text);
      const source = serialFactoryDefinitionSchema.safeParse(raw.ok ? raw.value : null);
      return (
        preview
          ? latest.digest === preview.digest
          : source.success && sameDefinitionValue(source.data, latest.source)
      )
        ? {
            text: "The saved draft matches what you submitted. The release hasn’t changed.",
            currentDraftId: latest.id,
          }
        : null;
    }
  }

  async function provision(action: FactorySetupAction) {
    const repairing = action.action === "repair-default-pipeline";
    if (!snapshot || dirty || locked || (!snapshot.setup && !repairing)) return;
    const success =
      action.action === "assign-repository"
        ? "Repository assigned."
        : repairing
          ? "Starter stages restored to the live default pipeline."
          : "Pipeline created. Add a stage to start your draft.";
    await runWrite({
      operation: "setup",
      commit: () =>
        fetchFactoryEditor(
          `${api}/setup`,
          factorySetupMutationResponseSchema,
          factoryEditorPost({
            ...action,
            expectedActivationNumber: snapshot.activationNumber,
            expectedDraftId: snapshot.draft?.id ?? null,
          }),
        ),
      async accept(receipt) {
        const current = await loadWorkspace();
        const status = await verifySetup(current, receipt);
        if (!status) throw new Error("Unexpected setup state.");
        notifySessionRepositoriesChanged(workspaceId);
        setSnapshot(current.snapshot);
        setHistory(current.history);
        setEdit(editFrom(current.snapshot, edit?.input.kind));
        setPreview(null);
        refreshProfile();
        nextSetupFocus.current =
          action.action === "create-pipeline" || (repairing && workingSource(current.snapshot))
            ? "definition-field-stages"
            : "factory-setup";
        setFeedback({ kind: "success", text: status });
      },
      verify: verifySetup,
      acknowledged: "Setup was saved. Check its status to see the changes.",
      unconfirmed: "Couldn’t confirm the setup change. Check Setup before trying again.",
    });

    async function verifySetup(current: EditorWorkspace, receipt?: { id: string }) {
      if (action.action === "repair-default-pipeline") {
        const live = current.snapshot.defaultPipeline;
        if (receipt && receipt.id !== action.pipelineId) return null;
        if (live?.id === action.pipelineId && live.hasActiveStages) {
          return receipt ? success : "The live default pipeline now has stages.";
        }
        return receipt
          ? "The repair was recorded, but the live default pipeline is unavailable."
          : null;
      }
      const setup = current.snapshot.setup;
      if (!setup) return null;
      if (action.action === "create-pipeline") {
        if (!setup.hasPipeline)
          return receipt ? "Pipeline created, but it’s no longer available." : null;
        const pipelineId = workingSource(current.snapshot)?.pipeline;
        if (receipt && pipelineId && pipelineId !== receipt.id)
          return "Pipeline created, but Setup now points to a different pipeline.";
        return receipt
          ? success
          : "This factory now has a pipeline. Add a stage to start your draft.";
      }
      if (receipt)
        return setup.repositories.some(({ id }) => id === receipt.id)
          ? success
          : "Repository assigned, but it’s no longer available to this factory.";
      const { events } = await fetchFactoryEditor(
        `/api/workspaces/${workspaceId}/factories/${current.history.factoryId}/audit?limit=100`,
        setupAuditSchema,
      );
      const assignment = events.find(
        ({ action: event, detail }) =>
          event === "factory.repository_assigned" &&
          detail?.previousRepositoryId === action.repositoryId,
      );
      return assignment &&
        setup.repositories.some(({ id }) => id === assignment.detail?.repositoryId)
        ? "The selected repository is now assigned to this factory."
        : null;
    }
  }

  function activate({
    operation,
    expected,
    document,
    success,
    canary,
    targetActivationNumber,
    commit,
  }: {
    operation: ActivationOperation;
    expected: number;
    document: FactoryEditorDocument;
    success: string;
    canary?: RoutingCanarySelection;
    targetActivationNumber?: number;
    commit: () => Promise<ActivationReceipt>;
  }) {
    const activationNumber = expected + 1;
    const acknowledged =
      operation === "rollback"
        ? "Rollback recorded."
        : operation === "activate-routing"
          ? canary
            ? "Routing canary started."
            : "Reviewed routing activated."
          : "Draft published.";
    const expectedMode =
      operation === "activate-routing"
        ? "active"
        : operation === "publish" && document.source.modelRouting
          ? "shadow"
          : undefined;
    return runWrite({
      operation,
      async commit() {
        const receipt = await commit();
        if (
          receipt.activationNumber !== activationNumber ||
          (operation === "rollback" && receipt.revisionId !== document.id)
        )
          throw new Error("Unexpected activation receipt.");
        return receipt;
      },
      async accept(receipt) {
        const current = await loadWorkspace();
        const status = await verifyActivation(current, receipt);
        if (!status) throw new Error("Unexpected activation state.");
        notifySessionRepositoriesChanged(workspaceId);
        setSnapshot(current.snapshot);
        setHistory(current.history);
        setEdit(editFrom(current.snapshot, edit?.input.kind));
        setPreview(null);
        setConflict(false);
        setFeedback({ kind: "success", text: status }, true);
      },
      verify: verifyActivation,
      acknowledged: `${acknowledged} Check the release history to see what’s current.`,
    });

    async function verifyActivation(current: EditorWorkspace, receipt?: ActivationReceipt) {
      const head = current.snapshot;
      const isCurrent = head.activationNumber === activationNumber;
      const activation =
        current.history.activations.find((row) => row.activationNumber === activationNumber) ??
        (!isCurrent && head.activationNumber > activationNumber
          ? (
              await fetchFactoryEditor(
                `${api}?beforeActivationNumber=${activationNumber + 1}&limit=1`,
                factoryEditorHistoryResponseSchema,
              )
            ).activations.find((row) => row.activationNumber === activationNumber)
          : undefined);
      if (
        !activation ||
        activation.previousActivationNumber !== (expected || null) ||
        (receipt &&
          (activation.revisionId !== receipt.revisionId ||
            (receipt.id && activation.id !== receipt.id)))
      )
        return null;
      const exact =
        receipt && isCurrent && head.published?.id === activation.revisionId
          ? head.published
          : await readDefinition(
              editorApi,
              { revision: activation.revisionId, activation: activationNumber },
              undefined,
              !receipt,
            );
      if (
        exact.kind !== "revision" ||
        exact.id !== activation.revisionId ||
        exact.digest !== document.digest ||
        (operation !== "rollback" && exact.sourceDraftId !== document.id)
      )
        return null;
      if (receipt) return isCurrent ? success : `${acknowledged} A newer release is now current.`;
      const evidence = exact.activationEvidence;
      if (!evidence || (expectedMode && evidence.routingMode !== expectedMode)) return null;
      if (
        evidence.rollbackTargetActivationNumber !==
        (operation === "rollback" ? targetActivationNumber : null)
      )
        return null;
      if (operation === "activate-routing") {
        const activeCanary = evidence.canary;
        if (
          canary
            ? !activeCanary ||
              activeCanary.activationNumber !== activationNumber ||
              activeCanary.baselineActivationNumber !== expected ||
              activeCanary.baselineRevisionId !== snapshot?.published?.id ||
              activeCanary.candidateRevisionId !== exact.id ||
              activeCanary.taskClassId !== canary.taskClassId ||
              activeCanary.candidateBps !== canary.candidateBps
            : activeCanary
        )
          return null;
      }
      const recorded =
        operation === "rollback"
          ? "The selected revision was restored"
          : operation === "activate-routing"
            ? canary
              ? "The selected routing canary started"
              : "The selected routing was activated"
            : "This draft was published";
      const shadow = expectedMode === "shadow" ? " Routing started in shadow mode." : "";
      const newer = isCurrent ? "" : " A newer release is now current.";
      return `${recorded} as release #${activationNumber}.${shadow}${newer}`;
    }
  }

  async function publish(target: PublishTarget) {
    const draft = snapshot?.draft;
    if (
      !draft ||
      !reviewMatches ||
      dirty ||
      locked ||
      !draftTests.eligible ||
      target.draftId !== draft.id ||
      target.digest !== draft.digest ||
      target.activationNumber !== activationNumber ||
      target.testId !== draftTests.passingTest?.id
    ) {
      throw new Error("Review the current saved draft and configuration test before publishing.");
    }
    const error = await activate({
      operation: "publish",
      expected: target.activationNumber,
      document: draft,
      success: draft.source.modelRouting
        ? "Definition published. Routing is in shadow mode."
        : "Draft published for new sessions.",
      async commit() {
        const { snapshot } = await fetchFactoryEditor(
          `${api}/settings`,
          publishedSnapshotSchema,
          factoryEditorPost({
            action: "publish",
            expectedActivationNumber: target.activationNumber,
            draftId: draft.id,
          }),
        );
        if (snapshot.published.digest !== draft.digest)
          throw new Error("Unexpected publication receipt.");
        return { revisionId: snapshot.published.id, activationNumber: snapshot.activationNumber };
      },
    });
    if (error) {
      draftTests.refresh();
      throw error;
    }
  }

  async function activateReviewedRouting(target: ReviewedRoutingActivationTarget) {
    if (
      !draft?.source.modelRouting ||
      !draft.routingDraftReceipts?.length ||
      draft.routingQualification?.status === "stale" ||
      locked ||
      dirty ||
      !draftTests.eligible ||
      target.activationNumber !== activationNumber ||
      target.draftId !== draft.id ||
      target.digest !== draft.digest
    ) {
      throw new Error(
        "Review the current saved draft and configuration test before activating routing.",
      );
    }
    const error = await activate({
      operation: "activate-routing",
      expected: target.activationNumber,
      document: draft,
      canary: target.canary,
      success: target.canary
        ? "Routing canary started for new sessions."
        : "Reviewed routing activated for new sessions.",
      async commit() {
        const { activation } = await fetchFactoryEditor(
          api,
          activationSavedSchema,
          factoryEditorPost({
            action: "activate-routing",
            expectedActivationNumber: target.activationNumber,
            draftId: target.draftId,
            ...(target.canary ? { canary: target.canary } : {}),
          }),
        );
        return activation;
      },
    });
    if (error) {
      draftTests.refresh();
      throw error;
    }
  }

  async function selectRevision({
    revisionId,
    activationNumber: activation,
  }: FactoryEditorActivation) {
    await run("select", () => loadSelection({ revision: revisionId, activation }, activation));
  }

  async function loadMore() {
    const before = history?.nextBeforeActivationNumber;
    if (!before) return;
    await run("history", async () => {
      const page = await fetchFactoryEditor(
        `${api}?beforeActivationNumber=${before}`,
        factoryEditorHistoryResponseSchema,
      );
      setHistory((current) =>
        current
          ? {
              ...current,
              activations: [...current.activations, ...page.activations],
              nextBeforeActivationNumber: page.nextBeforeActivationNumber,
            }
          : page,
      );
    });
  }

  async function rollback(
    revisionId: string,
    expectedActivationNumber: number,
    targetActivationNumber: number,
  ) {
    if (
      dirty ||
      locked ||
      restoreHeadChanged ||
      !revisionTests.eligible ||
      !selected ||
      selectedRevision !== revisionId ||
      selectedActivationNumber !== targetActivationNumber ||
      expectedActivationNumber !== activationNumber
    ) {
      throw new Error("Review the current test result before activating this revision.");
    }
    const error = await activate({
      operation: "rollback",
      expected: expectedActivationNumber,
      document: selected,
      targetActivationNumber,
      success: "Rolled back to the selected revision for new sessions.",
      async commit() {
        const { activation } = await fetchFactoryEditor(
          api,
          activationSavedSchema,
          factoryEditorPost({
            action: "rollback",
            expectedActivationNumber,
            revisionId,
            targetActivationNumber,
          }),
        );
        return activation;
      },
    });
    if (error) {
      revisionTests.refresh();
      throw error;
    }
  }

  function receiptHref(document: FactoryEditorDocument, test: string) {
    const query =
      document.kind === "draft"
        ? { draft: document.id, test }
        : {
            revision: document.id,
            activation: document.activationNumber,
            restoreFrom:
              document.id === requestedRevision && document.activationNumber === requestedActivation
                ? requestedRestoreFrom
                : undefined,
            test,
          };
    return `${workspaceFactoryDefinitionPath(workspaceSlug, { ...query, factory: factoryId })}#candidate-tests`;
  }

  function resetToLatest(value?: DraftReviewValue) {
    if (!snapshot) return;
    const latest = editFrom(snapshot, edit?.input.kind);
    const source = value?.source;
    const name = value?.pipelineName;
    const keepRename = source && name !== undefined && name !== latest?.originalPipelineName;
    setEdit(
      source && latest
        ? {
            ...latest,
            ...(keepRename ? { pipelineRename: { pipelineId: source.pipeline, name } } : {}),
            input:
              latest.input.kind === "json"
                ? { kind: "json", text: sourceText(source) }
                : { kind: "structured", value: source },
          }
        : latest,
    );
    setPreview(null);
    setDiagnostics([]);
    setFeedback(
      source
        ? {
            kind: "info",
            text:
              !keepRename && sameDefinitionValue(source, latest?.original)
                ? "You’re up to date with the latest definition."
                : "Reviewed edits applied. Save the draft to share them.",
          }
        : null,
    );
    editControlsRef.current?.focus();
  }

  function useCredentialBinding(id: string) {
    if (!edit || !canUseCredentialBinding) return;
    const value = { ...edit.original, credentialBindingId: id };
    replaceInput(
      edit.input.kind === "structured"
        ? { kind: "structured", value }
        : { kind: "json", text: sourceText(value) },
    );
    setFeedback({
      kind: "success",
      text: "Binding added to the editor. Save the draft, then publish it to use the binding in new sessions.",
    });
  }

  const writeStatus = writeRecovery ? (
    <div
      className="space-y-2 scroll-mt-8"
      id="definition-write-status"
      ref={writeStatusRef}
      tabIndex={-1}
    >
      <InlineActionMessage message={writeRecovery.message} />
      <Button className="ui-button" type="button" disabled={busy} onClick={() => void checkWrite()}>
        <ActionButtonLabel
          idle="Check change status"
          pending={pending === "check-write"}
          pendingLabel="Checking status…"
        />
      </Button>
      {writeRecovery.checked ? (
        <Button
          className="ui-button ml-2"
          type="button"
          disabled={busy}
          onClick={() => void reload()}
        >
          Review latest definition
        </Button>
      ) : null}
    </div>
  ) : null;

  const capabilityProbe = (
    target: FactoryEditorDocument,
    onCurrentChange?: (current: boolean | null) => void,
  ) => {
    const provider = target.bundle.sandboxProvider;
    const sandboxConnected = Boolean(snapshot?.readySandboxProviders.includes(provider));
    return (
      <>
        <p className="type-secondary text-muted">
          This checks the sandbox. It doesn’t run a configuration test or change workspace
          readiness.
        </p>
        <FactoryCapabilityProbe
          key={`${target.kind}:${target.id}:${capabilityRepository ?? ""}`}
          canManage={!busy}
          connectionRevision={
            snapshot?.sandboxProviders?.find((entry) => entry.provider === provider)
              ?.connectionRevision
          }
          definitionEndpoint={`${api}/capability-check`}
          onCheckChange={refreshProfileAfterCheck}
          onCurrentChange={onCurrentChange}
          pinnedRepositoryId={capabilityRepository}
          repositories={repositories}
          sandboxConnected={sandboxConnected}
          setFlashMessage={capabilityFeedback}
          target={target}
          workspaceId={workspaceId}
        />
        {!sandboxConnected ? (
          <ButtonLink
            className="ui-button"
            href={workspaceIntegrationsPath(workspaceSlug, "sandbox")}
          >
            Sandbox connections
          </ButtonLink>
        ) : null}
      </>
    );
  };
  /** The sandbox check and the readiness it feeds, for one saved definition. */
  const definitionChecks = (
    target: FactoryEditorDocument,
    options: {
      capabilityAnchorId: string;
      profileAnchorId?: string;
      subject: string;
      onCurrentChange?: (current: boolean | null) => void;
    },
  ) => (
    <>
      <FactoryExecutionProfilePanel
        anchorId={options.profileAnchorId}
        api={api}
        capabilityAnchorId={options.capabilityAnchorId}
        refresh={profileRefresh}
        target={target}
        workspaceSlug={workspaceSlug}
      />
      <div className="scroll-mt-8" id={options.capabilityAnchorId} tabIndex={-1}>
        <DefinitionPanel
          title="Sandbox check"
          tagline={`${options.subject} · ${target.digest.slice(0, 12)}`}
        >
          <div className="ui-sheet space-y-4 p-4 sm:p-5">
            {capabilityProbe(target, options.onCurrentChange)}
          </div>
        </DefinitionPanel>
      </div>
    </>
  );
  // The page a Verify setup link opens: one repository's check for one exact definition.
  const linkedSandboxCapability = capabilityRepository ? (
    <div className="scroll-mt-8" id="capability-check" tabIndex={-1}>
      <PageSection
        title="Sandbox capability"
        tagline={
          capabilityTarget && !capabilityUnavailable
            ? `Capability check for the selected ${capabilityTarget.kind} · ${capabilityTarget.digest.slice(0, 12)}`
            : undefined
        }
      >
        <div className="ui-sheet space-y-4 p-4 sm:p-5">
          {snapshot && capabilityTarget && !capabilityUnavailable ? (
            capabilityProbe(capabilityTarget)
          ) : (
            <p className="type-secondary text-muted" role="status">
              {capabilityUnavailable
                ? "The linked factory definition is unavailable. Reload the definition to try again."
                : "Loading the linked factory definition…"}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <ButtonLink
              className="ui-button"
              href={workspaceIntegrationsPath(workspaceSlug, "verify-setup")}
            >
              Back to Verify setup
            </ButtonLink>
            <ButtonLink
              className="ui-button"
              href={workspaceFactoryDefinitionPath(workspaceSlug, { factory: factoryId })}
            >
              Open Runtime &amp; Releases
            </ButtonLink>
          </div>
        </div>
      </PageSection>
    </div>
  ) : null;
  const setup = snapshot?.setup;
  const setupPanel = setup && snapshot && (
    <FactorySetupPanel
      api={api}
      busy={locked}
      dirty={dirty}
      onProvision={provision}
      pending={pending === "setup"}
      refresh={profileRefresh}
      setup={setup}
      snapshot={snapshot}
      workspaceSlug={workspaceSlug}
    />
  );
  const setupRepoIds = setup?.repositories.map(({ id }) => id) ?? [];
  const setupBelowEditor = Boolean(
    setup &&
    snapshot?.published &&
    edit &&
    !serialFactorySetupBlockers({
      definition: snapshot.published.bundle,
      repositoryIds: setupRepoIds,
      pipelineAvailable: setup.pipelineAvailable,
      connectedSandboxProviders: snapshot.readySandboxProviders,
    }).length &&
    (!snapshot.draft ||
      (setupRepoIds.includes(snapshot.draft.bundle.repositoryId) &&
        snapshot.readySandboxProviders.includes(snapshot.draft.bundle.sandboxProvider))),
  );

  let workbench: ReactNode = null;
  if (showEditor && snapshot && (edit || !snapshot.setup || conflict || selected)) {
    const structured = edit?.input.kind === "structured" ? edit.input.value : undefined;
    const editedSections =
      edit && structured
        ? editedDefinitionSections(edit.original, structured)
        : new Set<DefinitionSectionKey>();
    if (edit?.pipelineRename) editedSections.add("stages");
    const sectionIssues = new Map<DefinitionSectionKey, number>();
    if (structured) {
      for (const { path } of diagnostics) {
        const key = definitionSectionForField(path[0]);
        if (key) sectionIssues.set(key, (sectionIssues.get(key) ?? 0) + 1);
      }
    }
    const publishedBundle = snapshot.published?.bundle ?? null;
    const countChanges = (after: Pick<FactoryEditorContent, "bundle">, rename?: string) => {
      const { fields, stages } = compareFactoryDefinitions(publishedBundle, after.bundle);
      return fields.length + stages.length + Number(Boolean(rename));
    };
    // A validated edit gets its own comparison only while it differs from the saved draft,
    // so the draft that publishing would release always stays on the page.
    const validatedEdit = preview && (dirty || !draft) ? preview : null;
    const reviewedChanges = validatedEdit
      ? countChanges(validatedEdit, previewRename)
      : draft
        ? countChanges(draft, draftRename)
        : 0;
    // Present from the start so Test and Publish keep their step numbers once an edit is validated.
    const showChanges = Boolean(edit || draft || snapshot.published);
    const showTest = Boolean(edit || draft);
    const testBadge: DefinitionNavItem["badge"] =
      !workingTarget || releaseSandboxCurrent === null
        ? undefined
        : releaseSandboxCurrent
          ? { tone: "success", text: "Passed" }
          : { tone: "warning", text: "Not passed" };
    const publishStepBadge: DefinitionNavItem["badge"] = draft
      ? publishBadge(readiness.state)
      : undefined;

    const configureItems: DefinitionNavItem[] = structured
      ? definitionSections.map(({ key, title }, index) => {
          const issues = sectionIssues.get(key);
          const badge: DefinitionNavItem["badge"] = issues
            ? { tone: "issue", text: `${issues} ${issues === 1 ? "issue" : "issues"}` }
            : editedSections.has(key)
              ? { tone: "edited", text: "Edited" }
              : undefined;
          return { id: definitionSectionId(key), label: title, number: index + 1, badge };
        })
      : [
          ...(edit ? [{ id: definitionSectionId("source"), label: "Definition source" }] : []),
          { id: definitionSectionId("resolved"), label: "Resolved definition" },
        ].map((item, index) => ({ ...item, number: index + 1 }));
    const releaseItems: DefinitionNavItem[] = [
      ...(showChanges
        ? [
            {
              id: definitionSectionId("review"),
              label: "Review changes",
              badge: reviewedChanges
                ? ({ tone: "neutral", text: String(reviewedChanges) } as const)
                : undefined,
            },
          ]
        : []),
      ...(showTest ? [{ id: definitionSectionId("test"), label: "Test", badge: testBadge }] : []),
      ...(edit
        ? [{ id: definitionSectionId("publish"), label: "Publish", badge: publishStepBadge }]
        : []),
      // Release is its own sequence, so its steps count from one.
    ].map((item, index) => ({ ...item, number: index + 1 }));
    const numbered = [...configureItems, ...releaseItems];
    const sectionNumber = (key: string) =>
      numbered.find(({ id }) => id === definitionSectionId(key))?.number;
    const navGroups: DefinitionNavGroup[] = [
      { label: "Configure", items: configureItems },
      { label: "Release", items: releaseItems },
      {
        label: "More",
        items: [
          ...(showHistory ? [{ id: "revision-history", label: "Revision history" }] : []),
          ...(setupBelowEditor ? [{ id: "factory-setup", label: "Setup" }] : []),
        ],
      },
    ].filter(({ items }) => items.length);

    const routingPreview = (
      <FactoryRoutingPreview
        key={draft ? `${draft.id}:${draft.digest}:${activationNumber}` : "no-routing-draft"}
        activationNumber={activationNumber}
        api={api}
        disabled={locked || dirty}
        disabledReason={
          conflict || stale
            ? "Reload the definition before previewing routing."
            : dirty
              ? "Save draft changes before previewing routing."
              : null
        }
        draft={draft}
        references={namedReferences.options.routing ?? []}
      />
    );
    const scorerBindings = (
      <FactoryScorerBindings
        factoryId={history?.factoryId ?? factoryId}
        workspaceSlug={workspaceSlug}
        options={namedReferences.options.scorers ?? []}
        definitions={[
          { label: "Active definition", content: snapshot.published },
          { label: "Saved draft", content: snapshot.draft },
          { label: "Validated edit", content: preview },
          {
            label: selected?.kind === "draft" ? "Historical draft" : "Historical definition",
            content:
              selected?.id !== snapshot.published?.id && selected?.id !== snapshot.draft?.id
                ? selected
                : null,
          },
        ]}
      />
    );
    const serviceCredentials =
      capabilityTarget?.bundle.executionGrant && history ? (
        <DefinitionPanel
          anchorId="service-credentials"
          tagline={
            <>
              {capabilityTarget.kind === "draft"
                ? selected && selected.id !== snapshot.draft?.id
                  ? "Selected draft"
                  : "Saved draft"
                : selected
                  ? `Selected revision${selectedActivationNumber ? ` · Release #${selectedActivationNumber}` : ""}`
                  : "Current release"}{" "}
              · <code>{capabilityTarget.digest.slice(0, 12)}</code> · Grant v
              {capabilityTarget.bundle.executionGrant.version}
            </>
          }
          title="Service credentials"
        >
          {credentialScope ? (
            <ServiceCredentialsPanel
              key={capabilityTarget.id}
              endpoint={`/api/workspaces/${workspaceId}/factories/${history.factoryId}/secret-bindings`}
              scope={credentialScope}
              workspaceSlug={workspaceSlug}
              canUseBinding={canUseCredentialBinding}
              onChanged={refreshProfile}
              onUseBinding={useCredentialBinding}
            />
          ) : (
            <p className="type-secondary text-muted">
              Save an implementation agent revision and a supported model to attach a service
              credential.
            </p>
          )}
        </DefinitionPanel>
      ) : null;
    const toolPanels = (
      <>
        <FactoryMcpManifestInspector
          manifest={manifestTarget?.bundle.mcpManifest}
          tagline={
            manifestTarget
              ? `${manifestTargetLabel} · ${manifestTarget.digest.slice(0, 12)}`
              : undefined
          }
        />
        {serviceCredentials}
      </>
    );
    const workingSubject = workingTarget?.kind === "draft" ? "Saved draft" : "Current release";
    const releaseChecks = workingTarget
      ? definitionChecks(workingTarget, {
          capabilityAnchorId: "capability-check",
          // A linked revision keeps `#execution-profile` when it has a panel of its own.
          profileAnchorId: selectionChecksTarget ? "release-execution-profile" : undefined,
          subject: workingSubject,
          onCurrentChange: reportReleaseSandbox,
        })
      : null;
    const sandboxStatus =
      workingTarget && showTest ? (
        <p className="type-secondary flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-content border border-border px-4 py-2.5 text-muted">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            Sandbox check for the {workingSubject.toLowerCase()}
            {releaseSandboxCurrent === null ? null : (
              <Status
                compact
                label={releaseSandboxCurrent ? "Passed" : "Not passed"}
                value={releaseSandboxCurrent ? "healthy" : "needs_attention"}
              />
            )}
          </span>
          <a className="text-accent underline underline-offset-2" href="#capability-check">
            Go to Test
          </a>
        </p>
      ) : null;
    const selectedComparison =
      selected && !selectedMatchesDraft ? (
        <DefinitionPanel
          actions={
            <Button
              className="ui-button"
              disabled={busy}
              onClick={() => void loadSelection(null)}
              type="button"
            >
              Clear revision selection
            </Button>
          }
          anchorId="selected-revision-diff"
          tagline={
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              <span>
                {selectedActivationNumber ? `Release #${selectedActivationNumber} · ` : ""}
                <code>{selected.digest.slice(0, 12)}</code>
              </span>
              <span>
                {snapshot.published
                  ? `Current release #${snapshot.activationNumber}`
                  : "No release"}
              </span>
            </span>
          }
          title={
            selected.kind === "revision"
              ? "Selected revision comparison"
              : "Historical draft comparison"
          }
        >
          <FactorySemanticDiff
            before={snapshot.published?.bundle ?? null}
            after={selected.bundle}
            afterLabel={selected.kind === "revision" ? "Selected revision" : "Historical draft"}
            stagedPolicies={selected.stagedPolicies}
            {...diffOptions}
          />
        </DefinitionPanel>
      ) : null;

    workbench = (
      <div className="grid min-w-0 gap-x-8 gap-y-4 lg:grid-cols-[200px_minmax(0,1fr)]">
        <DefinitionSectionNav groups={navGroups} />
        <div className="min-w-0">
          <StickyDefinitionBar>
            <div
              className="ui-sheet min-w-0 space-y-3 px-4 py-3"
              id="definition-edit-controls"
              ref={editControlsRef}
              tabIndex={-1}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                <dl className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px]">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <dt className="text-muted">Release</dt>
                    <dd className="font-medium">
                      {snapshot.published ? (
                        <Tooltip content={snapshot.published.digest}>
                          <Link
                            className="font-mono text-accent underline underline-offset-2"
                            href={workspaceFactoryDefinitionPath(workspaceSlug, {
                              factory: factoryId,
                              revision: snapshot.published.id,
                              activation: snapshot.activationNumber,
                            })}
                            target="_blank"
                            rel="noreferrer"
                          >
                            #{snapshot.activationNumber} · {snapshot.published.digest.slice(0, 12)}
                          </Link>
                        </Tooltip>
                      ) : (
                        "No release"
                      )}
                    </dd>
                  </div>
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <dt className="text-muted">Saved draft</dt>
                    <dd className="font-medium">
                      {snapshot.draft ? (
                        <Tooltip content={snapshot.draft.digest}>
                          <Link
                            className="font-mono text-accent underline underline-offset-2"
                            href={workspaceFactoryDefinitionPath(workspaceSlug, {
                              factory: factoryId,
                              draft: snapshot.draft.id,
                            })}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {snapshot.draft.digest.slice(0, 12)}
                          </Link>
                        </Tooltip>
                      ) : (
                        "No saved draft"
                      )}
                    </dd>
                  </div>
                  {edit ? (
                    <div className="flex min-w-0 items-baseline gap-1.5">
                      <dt className="text-muted">Working copy</dt>
                      <dd className={dirty ? "font-medium text-warning" : "text-muted"}>
                        <span role="status">{dirty ? "Unsaved edits" : "No unsaved edits"}</span>
                      </dd>
                    </div>
                  ) : null}
                </dl>
                {edit ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <div aria-label="Editing format" className="ui-segmented" role="group">
                      <GlassLens value={edit.input.kind} />
                      <button
                        aria-pressed={edit.input.kind === "structured"}
                        className="ui-segment"
                        disabled={busy || (locked && edit.input.kind !== "structured")}
                        onClick={() => void changeMode("structured")}
                        type="button"
                      >
                        {edit.input.kind === "structured" ? <span data-glass-highlight="" /> : null}
                        Structured
                      </button>
                      <button
                        aria-pressed={edit.input.kind === "json"}
                        className="ui-segment"
                        disabled={busy}
                        onClick={() => void changeMode("json")}
                        type="button"
                      >
                        {edit.input.kind === "json" ? <span data-glass-highlight="" /> : null}
                        JSON source
                      </button>
                    </div>
                    <Button
                      className="ui-button"
                      disabled={locked || emptyPipeline}
                      onClick={() => void validate()}
                      type="button"
                    >
                      <ActionButtonLabel
                        idle="Validate and preview"
                        pending={pending === "preview"}
                        pendingLabel="Validating…"
                      />
                    </Button>
                    <Button
                      className={
                        !locked && !emptyPipeline && (dirty || !snapshot.draft)
                          ? "ui-button-primary"
                          : "ui-button"
                      }
                      disabled={locked || emptyPipeline || (!dirty && Boolean(snapshot.draft))}
                      onClick={() => void save()}
                      type="button"
                    >
                      <ActionButtonLabel
                        idle="Save draft"
                        pending={pending === "save"}
                        pendingLabel="Saving…"
                      />
                    </Button>
                  </div>
                ) : null}
              </div>
              {edit && writeRecovery?.atDraft ? writeStatus : null}
              {edit && feedbackAtDraft && feedback ? (
                <div
                  className="max-h-56 space-y-2 overflow-y-auto"
                  ref={draftFeedbackRef}
                  tabIndex={-1}
                >
                  <InlineActionMessage message={feedback} />
                  {diagnostics.length ? (
                    <ul
                      aria-label="Validation diagnostics"
                      className="list-disc space-y-1 break-words pl-5 text-sm text-danger"
                    >
                      {diagnostics.map(({ path, message }, index) => {
                        const target = validationField(
                          path,
                          edit.input.kind === "structured" ? edit.input.value : undefined,
                        );
                        return (
                          <li key={index}>
                            <a
                              className="font-medium underline underline-offset-2"
                              href={`#${target.id}`}
                              onClick={(event) => {
                                const control =
                                  document.getElementById(target.id) ??
                                  (target.fallback
                                    ? document.getElementById(target.fallback)
                                    : null);
                                if (!control) return;
                                event.preventDefault();
                                revealDefinitionControl(control);
                                control.focus({ preventScroll: true });
                                control.scrollIntoView?.({ block: "center" });
                              }}
                            >
                              {target.label}
                            </a>
                            {": "}
                            {message}
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {preview && feedback.kind === "success" ? (
                    <a
                      className="text-sm text-accent underline underline-offset-2"
                      href="#semantic-diff"
                    >
                      Review changes
                    </a>
                  ) : null}
                </div>
              ) : null}
              {edit ? (
                <>
                  {conflict || stale ? (
                    <p className="type-secondary text-warning">
                      <a className="underline underline-offset-2" href="#draft-conflict">
                        {conflict ? "Load the latest definition" : "Review draft changes"}
                      </a>{" "}
                      before saving or validating.
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
          </StickyDefinitionBar>
          <div className="mt-3 min-w-0 space-y-3 empty:hidden">
            {conflict ? (
              <div className="space-y-2 rounded-content border border-warning/20 bg-warning-soft p-4">
                <p className="type-secondary text-foreground">
                  Reload the current definition to review the conflict. Reloading keeps your unsaved
                  edits.
                </p>
                <Button
                  className="ui-button"
                  disabled={busy}
                  id="draft-conflict"
                  onClick={() => void reload()}
                  ref={conflictReloadRef}
                  type="button"
                >
                  Load latest for review
                </Button>
              </div>
            ) : stale && edit ? (
              <DraftConflictReview
                busy={busy}
                input={edit.input}
                latest={latestReviewValue}
                onApply={resetToLatest}
                onDiscard={() => resetToLatest()}
                original={{ source: edit.original, pipelineName: edit.originalPipelineName }}
                pipelineName={edit.pipelineRename?.name ?? edit.originalPipelineName}
              />
            ) : null}
            {snapshot.routingCanary ? (
              <div className="type-secondary space-y-1">
                <p className="text-foreground">
                  Canary active · {snapshot.routingCanary.taskClassSlug} ·{" "}
                  {snapshot.routingCanary.candidateBps / 100}% candidate share
                </p>
                <Link
                  className="text-accent underline underline-offset-2"
                  href={`${workspaceAnalyticsPath(workspaceSlug, { factory: history?.factoryId ?? factoryId, routingCanary: snapshot.routingCanary.id })}#routing-canary`}
                  prefetch={false}
                >
                  View canary outcomes
                </Link>
                {snapshot.routingCanaryAlertId ? (
                  <Link
                    className="block text-accent underline underline-offset-2"
                    href={`${workspaceAnalyticsPath(workspaceSlug, {
                      factory: history?.factoryId ?? factoryId,
                      routingCanary: snapshot.routingCanary.id,
                      routingAlert: snapshot.routingCanaryAlertId,
                    })}#routing-canary`}
                    prefetch={false}
                  >
                    Review canary degradation alert
                  </Link>
                ) : null}
              </div>
            ) : snapshot.routingMode === "active" ? (
              <p className="type-secondary text-success">Routing active for new sessions</p>
            ) : null}
            <RoutingQualificationNotice
              status={snapshot.published?.routingQualification}
              subject="Published"
            />
            {selected && !selectedMatchesDraft ? (
              <p className="type-secondary rounded-content border border-border bg-control-muted px-3 py-2 text-foreground">
                Viewing{" "}
                {selected.kind === "revision"
                  ? `release #${selectedActivationNumber ?? "?"}`
                  : "a historical draft"}{" "}
                · <code>{selected.digest.slice(0, 12)}</code>.{" "}
                {preview
                  ? "The service credentials under Tools & access describe this selection. The MCP tool manifest shows your validated edit."
                  : "The MCP tool manifest and service credentials under Tools & access describe this selection."}{" "}
                {selectionChecksTarget
                  ? "Its sandbox check and execution profile are in Revision history. "
                  : null}
                <a
                  className="text-accent underline underline-offset-2"
                  href="#selected-revision-diff"
                >
                  Go to the comparison
                </a>
              </p>
            ) : null}
            {edit ? (
              <>
                {namedReferences.loading ? (
                  <p role="status" className="type-secondary text-muted">
                    Loading named references…
                  </p>
                ) : null}
                {namedReferences.failed ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p role="status" className="type-secondary text-muted">
                      Couldn’t load some choices. Existing selections are unchanged.
                    </p>
                    <Button className="ui-button" type="button" onClick={namedReferences.retry}>
                      Retry loading choices
                    </Button>
                  </div>
                ) : null}
                {invalidContextProposal ? (
                  <p role="status" className="type-secondary text-muted">
                    This Context link does not specify an exact source and revision.
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
          <div className="mt-6 min-w-0 space-y-10">
            <div className="min-w-0 space-y-5">
              <DefinitionGroupHeading label="Configure">
                {edit ? "Edits stay in your working copy until you save a draft." : null}
              </DefinitionGroupHeading>
              {edit?.input.kind === "structured" ? (
                <StructuredFactoryDefinitionEditor
                  agentsHref={workspaceAgentsPath(workspaceSlug, { factory: factoryId })}
                  benchmarksHref={workspaceBenchmarksPath(workspaceSlug, {
                    factory: factoryId,
                  })}
                  contextHref={workspaceContextPath(workspaceSlug, { factory: factoryId })}
                  contextProposal={contextProposal}
                  diagnostics={diagnostics}
                  governanceHref={`${workspaceGovernancePath(workspaceSlug, {
                    factory: factoryId,
                  })}#execution-grants`}
                  disabled={busy}
                  enabledSandboxProviders={
                    snapshot.sandboxProviders?.map(({ provider }) => provider) ??
                    snapshot.readySandboxProviders
                  }
                  extras={{
                    runtime: sandboxStatus,
                    agent: scorerBindings,
                    tools: toolPanels,
                    routing: routingPreview,
                  }}
                  repositories={repositories}
                  namedReferences={namedReferences}
                  onPipelineNameChange={renamePipeline}
                  pipelineNameError={
                    diagnostics.find(({ path }) => path[0] === "pipelineName")?.message
                  }
                  pipeline={
                    snapshot.pipeline
                      ? {
                          ...snapshot.pipeline,
                          name: edit.pipelineRename?.name ?? snapshot.pipeline.name,
                        }
                      : undefined
                  }
                  publishedAgentRevision={snapshot.published?.source.implementationAgent}
                  routingQualification={workingTarget?.routingQualification}
                  readySandboxProviders={snapshot.readySandboxProviders}
                  sandboxConnectionsHref={workspaceIntegrationsPath(workspaceSlug, "sandbox")}
                  workingAgent={
                    workingTarget?.bundle.implementationAgent
                      ? {
                          agentId: workingTarget.bundle.implementationAgent.agentId,
                          revisionId: workingTarget.bundle.implementationAgent.promptRevisionId,
                        }
                      : undefined
                  }
                  value={edit.input.value}
                  onChange={(value) => replaceInput({ kind: "structured", value })}
                />
              ) : (
                <div className="min-w-0 space-y-10">
                  {edit?.input.kind === "json" ? (
                    <DefinitionSection
                      headingId="definition-source-heading"
                      id={definitionSectionId("source")}
                      number={sectionNumber("source")}
                      title="Definition source"
                    >
                      <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
                        {edit.pipelineRename ? (
                          <p className="type-secondary text-muted">
                            Pending pipeline name: {edit.pipelineRename.name || "(empty)"}.{" "}
                            <Button
                              className="ui-button"
                              disabled={busy}
                              onClick={() => renamePipeline(undefined)}
                              type="button"
                            >
                              Clear rename
                            </Button>
                          </p>
                        ) : null}
                        <label className="block min-w-0 space-y-2 text-sm font-medium">
                          <span>Definition JSON</span>
                          <textarea
                            className="ui-textarea min-h-72 w-full resize-y font-mono text-sm"
                            id="definition-json"
                            rows={14}
                            disabled={busy}
                            onChange={(event) =>
                              replaceInput({ kind: "json", text: event.target.value })
                            }
                            spellCheck={false}
                            value={edit.input.text}
                          />
                        </label>
                      </div>
                    </DefinitionSection>
                  ) : null}
                  <DefinitionSection
                    description="What the definition resolves to, and the checks you can run against it."
                    headingId="definition-resolved-heading"
                    id={definitionSectionId("resolved")}
                    number={sectionNumber("resolved")}
                    title="Resolved definition"
                  >
                    {showTest ? null : releaseChecks}
                    {scorerBindings}
                    {toolPanels}
                    {routingPreview}
                  </DefinitionSection>
                </div>
              )}
            </div>
            {releaseItems.length ? (
              <div className="min-w-0 space-y-5">
                <DefinitionGroupHeading divided label="Release">
                  {draft ? (
                    <>
                      Saved draft <code>{draft.digest.slice(0, 12)}</code>
                      {snapshot.published
                        ? ` · replaces release #${activationNumber} when published`
                        : " · becomes the first release when published"}
                    </>
                  ) : edit ? (
                    "No saved draft yet. Save a draft to test and publish it."
                  ) : null}
                </DefinitionGroupHeading>
                <div className="min-w-0 space-y-10">
                  {showChanges ? (
                    <DefinitionSection
                      description={
                        validatedEdit && draft
                          ? "Your validated edit and the saved draft, each compared with the current release."
                          : validatedEdit
                            ? "The current release compared with the validated edit."
                            : draft
                              ? "The current release compared with the saved draft."
                              : undefined
                      }
                      headingId="definition-review-heading"
                      id={definitionSectionId("review")}
                      number={sectionNumber("review")}
                      title="Review changes"
                    >
                      <div className="min-w-0 space-y-6" id="semantic-diff">
                        {validatedEdit ? (
                          <div className="min-w-0 space-y-4">
                            {draft ? (
                              <h3 className="text-sm font-semibold text-foreground">
                                Validated edit, not saved yet
                              </h3>
                            ) : null}
                            {snapshot.pipeline && previewRename ? (
                              <p className="type-secondary">
                                Pipeline name: {snapshot.pipeline.liveName} → {previewRename}
                              </p>
                            ) : null}
                            <FactorySemanticDiff
                              before={publishedBundle}
                              after={validatedEdit.bundle}
                              afterLabel="Validated edit"
                              {...diffOptions}
                            />
                          </div>
                        ) : null}
                        {draft ? (
                          <div className="min-w-0 space-y-4" id="saved-draft-diff">
                            {validatedEdit ? (
                              <h3 className="text-sm font-semibold text-foreground">Saved draft</h3>
                            ) : null}
                            {snapshot.pipeline && draftRename ? (
                              <p className="type-secondary">
                                Pipeline name: {snapshot.pipeline.liveName} → {draftRename}
                              </p>
                            ) : null}
                            <StagedPolicyRequirements stagedPolicies={draft.stagedPolicies} />
                            <FactorySemanticDiff
                              before={publishedBundle}
                              after={draft.bundle}
                              afterLabel="Saved draft"
                              stagedPolicies={draft.stagedPolicies}
                              {...diffOptions}
                            />
                          </div>
                        ) : null}
                        {validatedEdit || draft ? null : (
                          <p className="type-secondary text-muted">
                            {snapshot.published
                              ? "Validate an edit to compare it with the current release."
                              : "Validate an edit to review what it would publish."}
                          </p>
                        )}
                      </div>
                    </DefinitionSection>
                  ) : null}
                  {showTest ? (
                    <DefinitionSection
                      description={
                        releaseChecks
                          ? "Publishing needs a current sandbox check for the saved draft."
                          : "Save a draft to check its sandbox."
                      }
                      headingId="definition-test-heading"
                      id={definitionSectionId("test")}
                      number={sectionNumber("test")}
                      title="Test"
                    >
                      {releaseChecks}
                    </DefinitionSection>
                  ) : null}
                  {edit ? (
                    <DefinitionSection
                      headingId="definition-publish-heading"
                      id={definitionSectionId("publish")}
                      number={sectionNumber("publish")}
                      title="Publish"
                    >
                      <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
                        {draft ? null : (
                          <p className="type-secondary text-muted">
                            Save a draft to test and publish it.
                          </p>
                        )}
                        {draft ? (
                          <PublishReview
                            activationNumber={activationNumber}
                            draft={draft}
                            pending={pending === "publish"}
                            passingTest={draftTests.passingTest}
                            testHref={
                              draftTests.passingTest
                                ? receiptHref(draft, draftTests.passingTest.id)
                                : undefined
                            }
                            readiness={readiness}
                            test={{
                              canStart: !locked && !dirty && draftTests.canTest,
                              pending: draftTests.panel.pending,
                              actionError: draftTests.panel.actionError,
                              onStart: draftTests.panel.onStart,
                              onCancel: draftTests.panel.onCancel,
                              onRefresh: draftTests.panel.onRefresh,
                              onViewEvidence: (testId) => {
                                if (draftTests.panel.selectedTestId !== testId) {
                                  draftTests.panel.onSelectTest(testId);
                                }
                                requestAnimationFrame(() =>
                                  document
                                    .getElementById("saved-draft-tests")
                                    ?.scrollIntoView?.({ block: "start" }),
                                );
                              },
                            }}
                            historyOpen={Boolean(
                              (selection?.test && draft.id === requestedDraft) ||
                              (reviewActivation !== undefined && !useHistoricalTestAnchor),
                            )}
                            history={
                              <div
                                className="scroll-mt-8"
                                id={useHistoricalTestAnchor ? undefined : "candidate-tests"}
                                tabIndex={reviewActivation === undefined ? undefined : -1}
                              >
                                <div className="scroll-mt-8" id="saved-draft-tests">
                                  <CandidateTestPanel
                                    {...draftTests.panel}
                                    activationNumber={activationNumber}
                                    controls={false}
                                    target={{ kind: "draft", id: draft.id, digest: draft.digest }}
                                    purpose="publish"
                                    allowStart={false}
                                    evidenceHref={(test) => receiptHref(draft, test)}
                                  />
                                </div>
                                {reviewActivation === undefined ? null : (
                                  <ButtonAnchor className="ui-button mt-3" href="#saved-draft-diff">
                                    Review saved draft changes
                                  </ButtonAnchor>
                                )}
                              </div>
                            }
                            onPublish={publish}
                            changeCount={countChanges(draft, draftRename)}
                          />
                        ) : null}
                        {draft?.source.modelRouting ? (
                          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                            <ReviewedRoutingActivation
                              activationNumber={activationNumber}
                              baselineAvailable={Boolean(
                                snapshot.published && !snapshot.routingCanary,
                              )}
                              draft={draft}
                              eligible={
                                !locked &&
                                !dirty &&
                                draftTests.eligible &&
                                draft.routingQualification?.status !== "stale" &&
                                Boolean(draft.routingDraftReceipts?.length)
                              }
                              factoryId={history?.factoryId ?? factoryId}
                              onActivate={activateReviewedRouting}
                              pending={pending === "activate-routing"}
                              restoreFocusRef={reloadButtonRef}
                              testHref={
                                reviewedRoutingTest
                                  ? receiptHref(draft, reviewedRoutingTest.id)
                                  : undefined
                              }
                              workspaceSlug={workspaceSlug}
                            />
                          </div>
                        ) : null}
                        <RoutingQualificationNotice
                          status={draft?.routingQualification}
                          subject="Draft"
                        />
                        {draft?.source.modelRouting &&
                        !draft.routingDraftReceipts?.length &&
                        draft.routingQualification?.status !== "stale" ? (
                          <p className="type-secondary text-muted">
                            Apply a qualified benchmark finding before activating routing.
                          </p>
                        ) : null}
                      </div>
                    </DefinitionSection>
                  ) : null}
                </div>
              </div>
            ) : null}
            {showHistory ? (
              <div className="min-w-0 space-y-6">
                <FactoryRevisionHistory
                  activations={history?.activations ?? []}
                  activeActivationNumber={snapshot.activationNumber}
                  activeRevisionId={snapshot.published?.id ?? null}
                  selectedRevisionId={selectedRevision}
                  selectedActivationNumber={selectedActivationNumber}
                  selectedDocument={selected}
                  nextBeforeActivationNumber={history?.nextBeforeActivationNumber ?? null}
                  busy={busy}
                  canManage={!dirty && !stale && !conflict && !writeRecovery}
                  activationEligible={!restoreHeadChanged && revisionTests.eligible}
                  compareHref={
                    selected && !selectedMatchesDraft ? "#selected-revision-diff" : undefined
                  }
                  passingTest={revisionTests.passingTest}
                  testHref={
                    selected && revisionTests.passingTest
                      ? receiptHref(selected, revisionTests.passingTest.id)
                      : undefined
                  }
                  activationBlockReason={
                    restoreConflict ??
                    (dirty
                      ? "Save or discard working edits before rolling back."
                      : conflictReason) ??
                    (!revisionTests.eligible
                      ? (revisionTests.panel.error ??
                        revisionTests.panel.eligibility?.reason ??
                        "This revision needs a passing configuration test for the current release.")
                      : null)
                  }
                  candidateTests={
                    historyCandidate ? (
                      <>
                        {selectionChecksTarget
                          ? definitionChecks(selectionChecksTarget, {
                              capabilityAnchorId: "selected-revision-capability-check",
                              subject:
                                selectionChecksTarget.kind === "revision"
                                  ? "Selected revision"
                                  : "Selected draft",
                            })
                          : null}
                        <div
                          className="scroll-mt-8"
                          id={!draft || useHistoricalTestAnchor ? "candidate-tests" : undefined}
                        >
                          {restoreConflict ? (
                            <p
                              className="ui-sheet type-secondary mb-3 p-4 text-muted"
                              role="status"
                            >
                              {restoreConflict}
                            </p>
                          ) : null}
                          <div className="scroll-mt-8" id="selected-revision-tests">
                            <CandidateTestPanel
                              {...revisionTests.panel}
                              activationNumber={activationNumber}
                              target={{
                                kind: historyCandidate.kind,
                                id: historyCandidate.id,
                                digest: historyCandidate.digest,
                              }}
                              purpose={isRollbackCandidate ? "rollback" : "history"}
                              allowStart={
                                !restoreHeadChanged && !locked && !dirty && revisionTests.canTest
                              }
                              disableReason={
                                conflictReason ??
                                (dirty && isRollbackCandidate
                                  ? "Save or discard your edits before testing a revision."
                                  : null)
                              }
                              evidenceHref={(test) => receiptHref(historyCandidate, test)}
                            />
                          </div>
                        </div>
                      </>
                    ) : null
                  }
                  onSelect={(activation) => void selectRevision(activation)}
                  onLoadMore={() => void loadMore()}
                  onRollback={rollback}
                  revisionHref={(revision, activation) =>
                    workspaceFactoryDefinitionPath(workspaceSlug, {
                      revision,
                      activation,
                      factory: factoryId,
                    })
                  }
                  sourceDraftHref={(draft) =>
                    workspaceFactoryDefinitionPath(workspaceSlug, { draft, factory: factoryId })
                  }
                />
                {selectedComparison}
              </div>
            ) : null}
            {setupBelowEditor ? setupPanel : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <PageContainer className="max-w-[1240px]">
      <PageHeader
        title="Runtime & Releases"
        description={
          factorySelection
            ? "Shared repository, sandbox, model defaults, pinned building blocks, and versioned releases for this factory."
            : factoryName
        }
        actions={
          <>
            {factorySelection ? (
              <FactoryDefinitionSwitch
                disabled={busy}
                dirty={dirty}
                onDiscard={() => {
                  if (recoveryKey) recoverableEdits.delete(recoveryKey);
                  resetToLatest();
                }}
                selection={factorySelection}
              />
            ) : null}
            {showEditor && setupBelowEditor ? (
              <ButtonAnchor className="ui-button" href="#factory-setup">
                Setup
              </ButtonAnchor>
            ) : null}
            {workbench && showHistory ? (
              <ButtonAnchor className="ui-button" href="#revision-history">
                Revision history
              </ButtonAnchor>
            ) : null}
            <Button
              className="ui-button"
              disabled={busy}
              onClick={() => void reload()}
              ref={reloadButtonRef}
              type="button"
            >
              <ActionButtonLabel
                idle="Reload definition"
                pending={pending === "reload"}
                pendingLabel="Loading…"
              />
            </Button>
          </>
        }
        actionsRightOnDesktop
      />
      {!loading && showEditor && routingDraftReceipts.length > 0 ? (
        <RoutingDraftEvidencePanel
          receipts={routingDraftReceipts}
          factoryId={factoryId}
          workspaceSlug={workspaceSlug}
        />
      ) : null}
      {((!feedbackAtDraft || !reviewMatches) && feedback) || loading ? (
        <div className="mb-6 space-y-2">
          {!feedbackAtDraft || !reviewMatches ? <InlineActionMessage message={feedback} /> : null}
          {loading ? (
            <p className="type-secondary text-muted" role="status">
              Loading definition…
            </p>
          ) : null}
        </div>
      ) : null}
      {writeRecovery && (!writeRecovery.atDraft || !reviewMatches) ? writeStatus : null}
      {capabilityRepository ? (
        linkedSandboxCapability
      ) : !reviewMatches ? (
        !loading ? (
          <section
            className="ui-sheet scroll-mt-8 space-y-3 p-4 sm:p-5"
            id="candidate-tests"
            tabIndex={-1}
          >
            <h2 className="type-section-title">Saved draft review</h2>
            <p className="type-secondary text-muted" role="status">
              {snapshot?.published?.sourceDraftId === requestedDraft
                ? "This saved draft is already published."
                : "The linked draft is no longer current for this release. Reload Default factory configuration before reviewing another draft."}
            </p>
            <ButtonLink
              className="ui-button"
              href={factorySettingsPath(workspaceSlug, "default-factory")}
            >
              Back to Default factory settings
            </ButtonLink>
          </section>
        ) : null
      ) : setup ? (
        setupBelowEditor && showEditor ? null : (
          setupPanel
        )
      ) : snapshot ? (
        <div className="scroll-mt-8" id="factory-setup" tabIndex={-1}>
          {!edit ||
          snapshot.defaultPipeline?.hasActiveStages === false ||
          snapshot.defaultPipeline === null ? (
            <section
              className="ui-sheet mb-6 space-y-3 p-4 sm:p-5"
              aria-labelledby="default-pipeline-setup"
            >
              <h2 className="type-section-title" id="default-pipeline-setup">
                Default pipeline setup
              </h2>
              {snapshot.defaultPipeline === null ? (
                <p className="type-secondary text-muted">
                  This workspace has no default pipeline. Ask the workspace owner to contact Wallie
                  support to restore it.
                </p>
              ) : snapshot.defaultPipeline?.hasActiveStages === false ? (
                <>
                  <p className="type-secondary text-muted">
                    The live default pipeline has no stages. Restore Plan → Build for setup and
                    legacy sessions. Previously archived Plan and Build stages keep their IDs and
                    contents. This doesn’t change any saved or published Factory definition.
                  </p>
                  <Button
                    className="ui-button"
                    disabled={locked || dirty}
                    onClick={() => {
                      if (snapshot.defaultPipeline)
                        void provision({
                          action: "repair-default-pipeline",
                          pipelineId: snapshot.defaultPipeline.id,
                        });
                    }}
                    type="button"
                  >
                    <ActionButtonLabel
                      idle="Restore starter stages"
                      pending={pending === "setup"}
                      pendingLabel="Restoring…"
                    />
                  </Button>
                  {dirty ? (
                    <p className="type-annotation text-muted">
                      Save or discard draft edits before repairing the live pipeline.
                    </p>
                  ) : null}
                </>
              ) : null}
              {!edit ? (
                repositories.length ? (
                  snapshot.defaultPipeline?.hasActiveStages ? (
                    <p className="type-secondary text-muted">
                      The saved pipeline couldn’t start a draft. Contact Wallie support if reloading
                      doesn’t help.
                    </p>
                  ) : null
                ) : (
                  <p className="type-secondary text-muted">
                    <Link
                      className="text-accent underline underline-offset-2"
                      href={workspaceIntegrationsPath(workspaceSlug, "github", {
                        factory: factoryId,
                      })}
                    >
                      Connect GitHub
                    </Link>{" "}
                    and{" "}
                    <Link
                      className="text-accent underline underline-offset-2"
                      href={workspaceIntegrationsPath(workspaceSlug, "repositories", {
                        factory: factoryId,
                      })}
                    >
                      prepare a repository
                    </Link>{" "}
                    before creating the first draft.
                  </p>
                )
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
      {workbench}
    </PageContainer>
  );
}
