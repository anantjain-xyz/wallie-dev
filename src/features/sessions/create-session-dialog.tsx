"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { z } from "zod/v4";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { useDictationAvailability } from "@/components/dictation/dictation-availability-context";
import { ArrowRightIcon } from "@/components/shared/icons/arrow-right-icon";
import { FactoryIcon } from "@/components/shared/icons/factory-icon";
import { GitHubIcon } from "@/components/shared/icons/github-icon";
import { LinearIcon } from "@/components/shared/icons/linear-icon";
import { XIcon } from "@/components/shared/icons/x-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { MultiSelectField } from "@/components/ui/multi-select-field";
import {
  ROUTE_NAVIGATION_STARTED_EVENT,
  useOptionalRouteProgress,
} from "@/components/ui/route-progress";
import { SelectField } from "@/components/ui/select";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { useOptionalToast, type ToastInput } from "@/components/ui/toast";
import { DictationButton } from "@/features/dictation/dictation-button";
import { insertDictatedText } from "@/features/dictation/text-insertion";
import { useDictationSupported } from "@/features/dictation/use-dictation";
import {
  createSessionFromClient,
  deletePendingSessionAttachmentFromClient,
  uploadSessionAttachmentFromClient,
  type CreateSessionInput,
  type SessionCreationFactory,
} from "@/features/sessions/client";
import {
  useSessionCreationDestination,
  type SessionCreationScope,
} from "@/features/sessions/creation-destination";
import { deriveSessionTitleFromPrompt } from "@/features/sessions/types";
import {
  PendingSessionCreation,
  type PendingSessionSnapshot,
  type SessionCreationPreview,
} from "@/features/sessions/pending-session-creation";
import { extractLinearIssueId } from "@/features/sessions/linear-issue-url";
import { SessionOptionsDisclosure } from "@/features/sessions/session-options-disclosure";
import {
  SessionImageAttachments,
  type SessionImageDraft,
} from "@/features/sessions/session-image-attachments";
import {
  isSessionSubmitShortcut,
  SESSION_SUBMIT_KEY_SHORTCUTS,
  sessionSubmitShortcutHint,
} from "@/features/sessions/session-submit-shortcut";
import {
  invalidateSessionRepositoryCache,
  preloadSessionRepositories as preloadSessionRepositoryCache,
  retrySessionRepositories,
  useSessionRepositories,
  type SessionRepositoryCacheKey,
  type SessionRepositorySnapshot,
} from "@/features/sessions/session-repository-cache";
import {
  routingOverrideSchema,
  type RoutingOverrideOptions,
} from "@/lib/model-routing/operation-contracts";
import {
  allowedSessionAttachmentMimeTypes,
  maxSessionAttachmentBytes,
  maxSessionAttachments,
  sessionAttachmentExpiryMs,
} from "@/lib/storage/contracts";
import { finishInteraction } from "@/lib/telemetry/interaction-rum";
import { workflowIntakeSelectionSchema } from "@/lib/factory-workflows/intake-selection";
import { workflowAuthoringApiPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

export type { SessionCreationScope } from "@/features/sessions/creation-destination";

const intakeOptionsSchema = z
  .object({
    definitionDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    options: workflowIntakeSelectionSchema.extend({ label: z.string() }).array(),
  })
  .refine(({ definitionDigest, options }) => definitionDigest !== null || options.length === 0);
const defaultWorkflowOption = { label: "Default pipeline", value: "" };
const factoryFieldId = "session-factory";

/** Where a recoverable draft was launched from, captured at submission time. */
export type SessionCreationLaunchTarget = {
  factoryId: string;
  returnTo?: string | null;
  workflowLaunchActivationId?: string | null;
};

type CreateSessionDialogProps = {
  creationContextKey?: string;
  creationScope: SessionCreationScope;
  initialFactories?: readonly SessionCreationFactory[];
  launchKey?: string;
  onClose: (reason?: "preview") => void;
  onCloseAutoFocus?: () => void;
  onDraftReset?: () => void;
  onPreviewChange?: (preview: SessionCreationPreview | null) => void;
  onReopen?: (target?: SessionCreationLaunchTarget) => void;
  open: boolean;
  returnTo?: string | null;
  userId: string;
  workspaceId: string;
  workspaceSlug: string;
  workflowLaunchActivationId?: string | null;
};

type OverrideTarget = RoutingOverrideOptions["targets"][number];

type ReplayableSessionAttempt = {
  input: CreateSessionInput & { factoryId: string };
  launchKey?: string;
  launchTarget: SessionCreationLaunchTarget;
  scopeKey: string;
  snapshot: PendingSessionSnapshot;
  workflowLabel: string;
};

type SessionCreationAttempt = ReplayableSessionAttempt & {
  recoverDraft: () => void;
};

/**
 * Images for a draft restored after a background failure. The restored draft must not
 * resubmit attachment IDs the server can no longer accept, so those images go back to
 * `local` and upload replacements before the next request.
 */
function restoredImageDrafts(
  attempt: { draft: { imageDrafts: SessionImageDraft[] }; input: CreateSessionInput },
  failure: { attachmentsChanged: boolean; requestAlreadyCreated: boolean },
): SessionImageDraft[] {
  const { imageDrafts } = attempt.draft;
  if (failure.requestAlreadyCreated) {
    // The original request created a session that now owns the submitted images:
    // forget their IDs instead of deleting them.
    const submittedIds = new Set(attempt.input.attachmentIds);
    return imageDrafts.map((image) =>
      image.attachmentId && submittedIds.has(image.attachmentId)
        ? { ...image, attachmentId: undefined, refreshAfter: undefined, status: "local" }
        : image,
    );
  }
  if (failure.attachmentsChanged) {
    // The server refused these IDs even if the browser still considers the images fresh.
    return imageDrafts.map((image) =>
      image.status === "ready" ? { ...image, refreshAfter: undefined, status: "local" } : image,
    );
  }
  return imageDrafts;
}

/** Serialized composer state carried with an attempt so it can be restored later. */
export type RecoverableSessionDraft = {
  canDiscardAttachments: boolean;
  errorMessage: string | null;
  excludedStageIds: string[];
  githubRepositoryId: string;
  imageDrafts: SessionImageDraft[];
  invalidateOverride: boolean;
  /** Null when the draft was set aside before a factory was chosen. */
  launchTarget: SessionCreationLaunchTarget | null;
  linearDraftUrl: string;
  linearFieldOpen: boolean;
  manualAutoApprovePlanStage: boolean;
  manualDraftSpecification: boolean;
  manualOverrideChoice: { scope: string; target: string } | null;
  manualWorkflowActivationId: string;
  overrideReason: string;
  prompt: string;
  reloadWorkflows: boolean;
  setupHref?: string;
  unconfirmedAttempt: ReplayableSessionAttempt | null;
};

type SessionCreationSubmission = {
  draft: RecoverableSessionDraft;
  input: CreateSessionInput & { factoryId: string };
  launchKey?: string;
  launchTarget: SessionCreationLaunchTarget;
  replay: boolean;
  scopeKey: string;
  snapshot: PendingSessionSnapshot;
  workflowLabel: string;
};

type ManagedCreationAttempt = ReplayableSessionAttempt & {
  draft: RecoverableSessionDraft;
  id: string;
  number?: number;
  canonicalUrl?: string;
  replay: boolean;
  status: "pending" | "committed" | "failed";
};

type ActiveCreationPreview = {
  attempt: ManagedCreationAttempt;
  attemptId: string;
  status: "pending" | "committed";
};

type FailedCreationAttempt = {
  draft: RecoverableSessionDraft;
  toastId: number | null;
};

/** Hand the composer's draft and its uploaded images to the caller; null when it has no edits. */
type SetAsideDraft = () => RecoverableSessionDraft | null;

type SessionCreationNotice = {
  attemptId?: string;
  toast: ToastInput;
};

function revokeAttemptPreviewUrls(attempt: ManagedCreationAttempt) {
  for (const image of attempt.draft.imageDrafts) {
    URL.revokeObjectURL(image.previewUrl);
  }
}

function canonicalPathname(canonicalUrl: string | undefined) {
  if (!canonicalUrl) return null;
  try {
    return new URL(canonicalUrl, "https://wallie.invalid").pathname;
  } catch {
    return null;
  }
}

function routingTargetKey({ ruleId, target, stageId }: OverrideTarget, stageScoped: boolean) {
  return stageScoped ? `${stageId}:${ruleId}:${target}` : `${ruleId}:${target}`;
}

/** Under per-stage routing `stageName` names the one stage the target overrides. */
function routingTargetLabel(
  { target, modelKey, harness, workerRuntime, definitionRevisionId }: OverrideTarget,
  stageName?: string,
) {
  const role = target === "primary" ? "Primary" : "Fallback";
  const runtime = workerRuntime === "node" ? "Node.js" : "Cloudflare Workers";
  // Two benchmark configurations can share a model; their definition revisions differ.
  const revision = definitionRevisionId ? ` · revision ${definitionRevisionId.slice(0, 8)}` : "";
  const label = `${role} · ${modelKey} · ${AGENT_PROVIDER_LABELS[harness]} · ${runtime}${revision}`;
  return stageName === undefined ? label : `${stageName} stage · ${label}`;
}

export function getLinearUrlError(value: string) {
  const trimmed = value.trim();
  if (!trimmed || extractLinearIssueId(trimmed)) {
    return null;
  }

  return "Paste a Linear issue link.";
}

function isSessionOptionsChangedError(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "session_options_changed";
}

/** The only repository this session can use, when there is nothing to choose. */
function fixedRepositoryOption(
  options: Array<{ label: string; value: string }>,
  selectedGithubRepositoryId: string,
) {
  return options.length === 1 && options[0].value === selectedGithubRepositoryId
    ? options[0]
    : undefined;
}

function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  if (Array.from(dataTransfer.types ?? []).includes("Files")) return true;
  return Array.from(dataTransfer.items ?? []).some((item) => item.kind === "file");
}

function extractDroppedFiles(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return [];
  const files = Array.from(dataTransfer.files ?? []);
  if (files.length > 0) return files;
  return Array.from(dataTransfer.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

const subscribeToNothing = () => () => undefined;

export function preloadSessionRepositories(input: SessionRepositoryCacheKey) {
  return preloadSessionRepositoryCache(input);
}

export function isCreateSessionSubmitDisabled(input: {
  hasRepositoryResult: boolean;
  isRepositoryStale: boolean;
  isSubmitting: boolean;
  linearUrl: string;
  prompt: string;
  selectedStageCount: number;
  stageCount: number;
  hasBlockingAttachments?: boolean;
}) {
  const hasInvalidLinearUrl = Boolean(getLinearUrlError(input.linearUrl));

  return (
    input.isSubmitting ||
    Boolean(input.hasBlockingAttachments) ||
    hasInvalidLinearUrl ||
    (!input.linearUrl.trim() && !input.prompt.trim()) ||
    !input.hasRepositoryResult ||
    input.isRepositoryStale ||
    input.stageCount === 0 ||
    input.selectedStageCount === 0
  );
}

// Keep a draft in the workspace shell's memory until it is submitted or discarded.
// The key also prevents a draft from crossing account or workspace boundaries.
export function CreateSessionDialog(props: CreateSessionDialogProps) {
  return <ScopedCreateSessionDialog {...props} key={`${props.userId}:${props.workspaceId}`} />;
}

function ScopedCreateSessionDialog({ onDraftReset, ...props }: CreateSessionDialogProps) {
  const [revision, setRevision] = useState(0);
  const [initialDraft, setInitialDraft] = useState<RecoverableSessionDraft | null>(null);
  const { dismissToast, pushToast } = useOptionalToast();
  const router = useRouter();
  const pathname = usePathname();
  const { startNavigation } = useOptionalRouteProgress();

  const openRef = useRef(props.open);
  const disposedRef = useRef(false);
  const inFlightRef = useRef(new Map<string, ManagedCreationAttempt>());
  const activePreviewRef = useRef<ActiveCreationPreview | null>(null);
  const failedRef = useRef(new Map<string, FailedCreationAttempt>());
  const deferredNoticesRef = useRef<SessionCreationNotice[]>([]);
  const wasOpenRef = useRef(props.open);
  const setAsideDraftRef = useRef<SetAsideDraft | null>(null);

  useLayoutEffect(() => {
    openRef.current = props.open;
  }, [props.open]);

  const publishNotice = useCallback(
    (notice: SessionCreationNotice) => {
      const id = pushToast(notice.toast);
      if (notice.attemptId) {
        const entry = failedRef.current.get(notice.attemptId);
        if (entry && entry.toastId === null) entry.toastId = id;
      }
    },
    [pushToast],
  );
  const notifyResult = useCallback(
    (notice: SessionCreationNotice) => {
      if (openRef.current) {
        deferredNoticesRef.current.push(notice);
        return;
      }
      publishNotice(notice);
    },
    [publishNotice],
  );

  useEffect(() => {
    if (props.open) return;
    const notices = deferredNoticesRef.current;
    if (notices.length === 0) return;
    deferredNoticesRef.current = [];
    for (const notice of notices) publishNotice(notice);
  }, [props.open, publishNotice]);

  const detachActivePreview = useCallback(
    ({ cancelCommittedNavigation = true }: { cancelCommittedNavigation?: boolean } = {}) => {
      const active = activePreviewRef.current;
      if (!active) return;
      activePreviewRef.current = null;
      props.onPreviewChange?.(null);
      if (active.status === "committed") {
        if (cancelCommittedNavigation) {
          router.replace(`${window.location.pathname}${window.location.search}`);
        }
        revokeAttemptPreviewUrls(active.attempt);
      }
    },
    [props, router],
  );

  const restoreDraft = useCallback(
    (draft: RecoverableSessionDraft, target?: SessionCreationLaunchTarget) => {
      setInitialDraft(draft);
      setRevision((current) => current + 1);
      props.onReopen?.(target);
    },
    [props],
  );

  const discardFailedAttempt = useCallback(
    (attemptId: string) => {
      const entry = failedRef.current.get(attemptId);
      if (!entry) return;
      failedRef.current.delete(attemptId);
      if (entry.toastId !== null) dismissToast(entry.toastId);
      for (const image of entry.draft.imageDrafts) URL.revokeObjectURL(image.previewUrl);
      if (!entry.draft.canDiscardAttachments) return;
      for (const image of entry.draft.imageDrafts) {
        if (!image.attachmentId) continue;
        void deletePendingSessionAttachmentFromClient({
          attachmentId: image.attachmentId,
          workspaceId: props.workspaceId,
        }).catch(() => undefined);
      }
    },
    [dismissToast, props.workspaceId],
  );

  const recoverFailedAttempt = useCallback(
    function recoverDraft(attemptId: string) {
      const entry = failedRef.current.get(attemptId);
      if (!entry) return;
      failedRef.current.delete(attemptId);
      if (entry.toastId !== null) dismissToast(entry.toastId);
      detachActivePreview({ cancelCommittedNavigation: true });
      // The composer holds one draft: offer the unsent one it replaces back the same way.
      const unsent = setAsideDraftRef.current?.();
      if (unsent) {
        const unsentId = crypto.randomUUID();
        failedRef.current.set(unsentId, { draft: unsent, toastId: null });
        notifyResult({
          attemptId: unsentId,
          toast: {
            title: "Your other draft is still here",
            description: unsent.prompt.trim()
              ? deriveSessionTitleFromPrompt(unsent.prompt)
              : undefined,
            duration: Infinity,
            action: {
              label: "Open draft",
              altText: "Recover the unsent session draft",
              onClick: () => recoverDraft(unsentId),
            },
            onDismiss: () => discardFailedAttempt(unsentId),
          },
        });
      }
      restoreDraft(entry.draft, entry.draft.launchTarget ?? undefined);
    },
    [detachActivePreview, discardFailedAttempt, dismissToast, notifyResult, restoreDraft],
  );

  const showPendingPreview = useCallback(
    (attempt: ManagedCreationAttempt) => {
      if (!props.onPreviewChange) return;
      props.onPreviewChange({
        content: (
          <PendingSessionCreation
            snapshot={attempt.snapshot}
            replay={attempt.replay}
            onDismiss={() => detachActivePreview({ cancelCommittedNavigation: true })}
          />
        ),
        dismiss: () => detachActivePreview({ cancelCommittedNavigation: true }),
      });
    },
    [detachActivePreview, props],
  );

  const handleFailure = useCallback(
    (attempt: ManagedCreationAttempt, error: unknown) => {
      const active = activePreviewRef.current;
      const isActive = active?.attemptId === attempt.id;
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const requestAlreadyCreated = code === "session_request_conflict";
      const attachmentsChanged = code === "session_attachments_changed";
      const knownRejection =
        error instanceof Error && "creationRejected" in error && error.creationRejected === true;
      const rejected =
        requestAlreadyCreated ||
        code === "session_options_changed" ||
        attachmentsChanged ||
        (!attempt.replay && knownRejection);
      const optionsChanged = isSessionOptionsChangedError(error);
      const routingDenied =
        Boolean(attempt.input.routingOverride) &&
        error instanceof Error &&
        "status" in error &&
        error.status === 403;
      if (optionsChanged || routingDenied) {
        invalidateSessionRepositoryCache(props.workspaceId, attempt.input.factoryId);
      }
      const setupHref =
        error instanceof Error && "setupHref" in error && typeof error.setupHref === "string"
          ? error.setupHref
          : undefined;
      const errorMessage = requestAlreadyCreated
        ? "A session was already created for that request. Check Sessions before starting another."
        : code === "session_options_changed"
          ? "Session options changed. Review the refreshed options, then start again."
          : attachmentsChanged
            ? "Refreshing changed or expired images. Start the session once they’re ready."
            : rejected
              ? error instanceof Error
                ? error.message
                : "Couldn’t start the session."
              : knownRejection && error instanceof Error
                ? `Couldn’t check the original request. A session may already exist. Your draft is still here. ${error.message}`
                : "A session may already exist. Your draft is still here. Retry the original request.";
      const draft: RecoverableSessionDraft = {
        ...attempt.draft,
        canDiscardAttachments: rejected && !requestAlreadyCreated,
        errorMessage,
        imageDrafts: restoredImageDrafts(attempt, { attachmentsChanged, requestAlreadyCreated }),
        invalidateOverride: optionsChanged || routingDenied,
        launchTarget: attempt.launchTarget,
        reloadWorkflows: optionsChanged && Boolean(attempt.input.workflowSelection),
        setupHref,
        unconfirmedAttempt: rejected
          ? null
          : {
              input: attempt.input,
              launchKey: attempt.launchKey,
              launchTarget: attempt.launchTarget,
              scopeKey: attempt.scopeKey,
              snapshot: attempt.snapshot,
              workflowLabel: attempt.workflowLabel,
            },
      };
      inFlightRef.current.delete(attempt.id);
      if (isActive) {
        activePreviewRef.current = null;
        props.onPreviewChange?.(null);
        restoreDraft(draft);
        return;
      }
      failedRef.current.set(attempt.id, { draft, toastId: null });
      const description = attempt.snapshot.factoryName
        ? `${attempt.snapshot.title} · ${attempt.snapshot.factoryName}`
        : attempt.snapshot.title;
      notifyResult({
        attemptId: attempt.id,
        toast: {
          title: requestAlreadyCreated
            ? "A session was already created for that request."
            : "Check your session request",
          description,
          tone: "danger",
          duration: Infinity,
          action: {
            label: "Open draft",
            altText: "Recover the session creation draft",
            onClick: () => recoverFailedAttempt(attempt.id),
          },
          onDismiss: () => discardFailedAttempt(attempt.id),
        },
      });
    },
    [discardFailedAttempt, notifyResult, props, recoverFailedAttempt, restoreDraft],
  );

  const runAttempt = useCallback(
    async (attempt: ManagedCreationAttempt) => {
      try {
        const result = await createSessionFromClient(attempt.input);
        if (disposedRef.current) return;
        inFlightRef.current.delete(attempt.id);
        const active = activePreviewRef.current;
        if (active?.attemptId === attempt.id) {
          active.status = "committed";
          active.attempt.status = "committed";
          active.attempt.canonicalUrl = result.canonicalUrl;
          active.attempt.number = result.number;
          startNavigation(result.canonicalUrl);
          router.push(result.canonicalUrl);
          return;
        }
        attempt.status = "committed";
        attempt.canonicalUrl = result.canonicalUrl;
        attempt.number = result.number;
        revokeAttemptPreviewUrls(attempt);
      } catch (error) {
        if (disposedRef.current) return;
        handleFailure(attempt, error);
      }
    },
    [handleFailure, router, startNavigation],
  );

  const submitInBackground = useCallback(
    (submission: SessionCreationSubmission) => {
      const attempt: ManagedCreationAttempt = {
        draft: submission.draft,
        id: submission.input.requestId ?? crypto.randomUUID(),
        input: submission.input,
        launchKey: submission.launchKey,
        launchTarget: submission.launchTarget,
        replay: submission.replay,
        scopeKey: submission.scopeKey,
        snapshot: submission.snapshot,
        status: "pending",
        workflowLabel: submission.workflowLabel,
      };
      inFlightRef.current.set(attempt.id, attempt);
      detachActivePreview({ cancelCommittedNavigation: true });
      activePreviewRef.current = { attempt, attemptId: attempt.id, status: "pending" };
      showPendingPreview(attempt);
      props.onClose("preview");
      setInitialDraft(null);
      setRevision((current) => current + 1);
      void runAttempt(attempt);
    },
    [detachActivePreview, props, runAttempt, showPendingPreview],
  );

  useEffect(() => {
    const failed = failedRef.current;
    const inFlight = inFlightRef.current;
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      for (const entry of failed.values()) {
        if (entry.toastId !== null) dismissToast(entry.toastId);
        for (const image of entry.draft.imageDrafts) URL.revokeObjectURL(image.previewUrl);
      }
      failed.clear();
      for (const attempt of inFlight.values()) {
        revokeAttemptPreviewUrls(attempt);
      }
      inFlight.clear();
      const active = activePreviewRef.current;
      if (active) revokeAttemptPreviewUrls(active.attempt);
      activePreviewRef.current = null;
      deferredNoticesRef.current = [];
    };
  }, [dismissToast]);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = props.open;
    if (props.open && !wasOpen) {
      detachActivePreview({ cancelCommittedNavigation: true });
    }
  }, [props.open, detachActivePreview]);

  useEffect(() => {
    const dismissForNavigation = () => {
      const active = activePreviewRef.current;
      if (!active || active.status !== "pending") return;
      activePreviewRef.current = null;
      props.onPreviewChange?.(null);
    };
    window.addEventListener(ROUTE_NAVIGATION_STARTED_EVENT, dismissForNavigation);
    window.addEventListener("popstate", dismissForNavigation);
    return () => {
      window.removeEventListener(ROUTE_NAVIGATION_STARTED_EVENT, dismissForNavigation);
      window.removeEventListener("popstate", dismissForNavigation);
    };
  }, [props]);

  useEffect(() => {
    const active = activePreviewRef.current;
    if (!active || active.status !== "committed") return;
    const committedPath = canonicalPathname(active.attempt.canonicalUrl);
    if (!committedPath || committedPath !== pathname) return;
    activePreviewRef.current = null;
    props.onPreviewChange?.(null);
    revokeAttemptPreviewUrls(active.attempt);
  }, [pathname, props]);

  const reset = useCallback(() => {
    setInitialDraft(null);
    onDraftReset?.();
    setRevision((current) => current + 1);
  }, [onDraftReset]);

  return (
    <CreateSessionDialogBody
      {...props}
      clearRecoveryToast={() => undefined}
      initialDraft={initialDraft}
      key={revision}
      notifyResult={(toast) => publishNotice({ toast })}
      onSubmitInBackground={props.onPreviewChange ? submitInBackground : undefined}
      onReset={reset}
      setAsideDraftRef={setAsideDraftRef}
    />
  );
}

function CreateSessionDialogBody({
  clearRecoveryToast,
  creationContextKey,
  creationScope,
  initialDraft = null,
  initialFactories,
  launchKey,
  notifyResult,
  onClose,
  onCloseAutoFocus,
  onSubmitInBackground,
  onPreviewChange,
  onReopen,
  onReset,
  open,
  returnTo,
  setAsideDraftRef,
  userId,
  workspaceId,
  workflowLaunchActivationId,
}: CreateSessionDialogProps & {
  clearRecoveryToast: () => void;
  initialDraft?: RecoverableSessionDraft | null;
  notifyResult: (toast: ToastInput) => void;
  onSubmitInBackground?: (submission: SessionCreationSubmission) => void;
  onReset: () => void;
  setAsideDraftRef: Ref<SetAsideDraft>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { startNavigation } = useOptionalRouteProgress();
  const errorRef = useRef<HTMLDivElement>(null);
  const fixedFactoryRef = useRef<HTMLDListElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const linearRef = useRef<HTMLInputElement>(null);
  const linkLinearRef = useRef<HTMLButtonElement>(null);
  const submitInFlightRef = useRef(false);
  const draftSubmittedRef = useRef(false);
  const sessionCommittedRef = useRef(false);
  const disposedRef = useRef(false);
  const transferredAttachmentIdsRef = useRef(new Set<string>());
  const transferredPreviewUrlsRef = useRef(new Set<string>());
  const imageDraftsRef = useRef<SessionImageDraft[]>(initialDraft?.imageDrafts ?? []);
  const restoredAttempt = initialDraft?.unconfirmedAttempt
    ? {
        ...initialDraft.unconfirmedAttempt,
        recoverDraft: () => onReopen?.(initialDraft.unconfirmedAttempt!.launchTarget),
      }
    : null;
  const attemptRef = useRef<SessionCreationAttempt | null>(restoredAttempt);
  const previewVisibleRef = useRef(false);
  const [unconfirmedAttempt, setUnconfirmedAttempt] = useState<SessionCreationAttempt | null>(
    restoredAttempt,
  );
  const unconfirmed = unconfirmedAttempt !== null;
  const destination = useSessionCreationDestination(
    creationScope,
    open,
    workspaceId,
    creationContextKey,
    initialFactories,
    // A restored draft goes back to the factory it was submitted to, not the page's.
    initialDraft?.launchTarget?.factoryId,
  );
  const targetFactoryId = destination.factory?.id.toLowerCase();
  const targetFactoryName = destination.catalogReady ? destination.factory?.name : undefined;
  const scopeKey = JSON.stringify([
    creationScope.kind,
    destination.editable ? creationContextKey : undefined,
    targetFactoryId,
    launchKey ?? { workflowLaunchActivationId },
  ]);
  const dialogContextRef = useRef({ open, scopeKey });
  useLayoutEffect(() => {
    dialogContextRef.current = { open, scopeKey };
  }, [open, scopeKey]);
  const workflowLaunchRequested = workflowLaunchActivationId !== undefined;
  const launchConflictsWithRetry =
    unconfirmed &&
    (launchKey !== unconfirmedAttempt.launchKey ||
      (workflowLaunchRequested &&
        (!workflowLaunchActivationId ||
          workflowLaunchActivationId !==
            unconfirmedAttempt.input.workflowSelection?.activationId)));
  const openOriginalDraft =
    launchConflictsWithRetry && onReopen && unconfirmedAttempt.launchKey !== undefined
      ? unconfirmedAttempt.recoverDraft
      : null;
  const factoryConflictsWithRetry =
    unconfirmed && unconfirmedAttempt.input.factoryId !== targetFactoryId;

  const refreshImagesOnOpen = useEffectEvent(() => {
    if (sessionCommittedRef.current) {
      onPreviewChange?.(null);
      onReset();
    } else if (!attemptRef.current && scopeOptionsReady) {
      refreshExpiredImages();
    }
  });

  useLayoutEffect(() => {
    if (sessionCommittedRef.current) onReset();
    if (previewVisibleRef.current) {
      previewVisibleRef.current = false;
      onPreviewChange?.(null);
    }
  }, [pathname, scopeKey, onPreviewChange, onReset]);

  useEffect(() => {
    const dismissForNavigation = () => {
      if (previewVisibleRef.current && !sessionCommittedRef.current) {
        previewVisibleRef.current = false;
        onPreviewChange?.(null);
      }
    };
    window.addEventListener(ROUTE_NAVIGATION_STARTED_EVENT, dismissForNavigation);
    window.addEventListener("popstate", dismissForNavigation);
    return () => {
      window.removeEventListener(ROUTE_NAVIGATION_STARTED_EVENT, dismissForNavigation);
      window.removeEventListener("popstate", dismissForNavigation);
    };
  }, [onPreviewChange]);

  useEffect(() => {
    if (open) {
      refreshImagesOnOpen();
      finishInteraction("open_create_dialog", "success");
    }
  }, [open]);

  useEffect(() => {
    if (open && destination.catalogReady && targetFactoryId) {
      void preloadSessionRepositories({ userId, workspaceId, factoryId: targetFactoryId }).catch(
        () => undefined,
      );
    }
  }, [open, destination.catalogReady, targetFactoryId, userId, workspaceId]);

  const [prompt, setPrompt] = useState(initialDraft?.prompt ?? "");
  const [manualDraftSpecification, setDraftSpecification] = useState(
    initialDraft?.manualDraftSpecification ?? false,
  );
  const [manualAutoApprovePlanStage, setAutoApprovePlanStage] = useState(
    initialDraft?.manualAutoApprovePlanStage ?? false,
  );
  const draftSpecification = !workflowLaunchRequested && manualDraftSpecification;
  const autoApprovePlanStage = !workflowLaunchRequested && manualAutoApprovePlanStage;
  const [manualWorkflowActivationId, setWorkflowActivationId] = useState(
    initialDraft?.manualWorkflowActivationId ?? "",
  );
  const workflowActivationId = unconfirmedAttempt
    ? (unconfirmedAttempt.input.workflowSelection?.activationId ?? "")
    : workflowLaunchRequested
      ? (workflowLaunchActivationId ?? "")
      : manualWorkflowActivationId;
  const [workflowCatalog, setWorkflowCatalog] = useState<{
    factoryId: string;
    definitionDigest: string;
    options: z.output<typeof intakeOptionsSchema>["options"] | null;
  } | null>(null);
  const [workflowOptionsRevision, setWorkflowOptionsRevision] = useState(0);
  const [workflowCatalogOpen, setWorkflowCatalogOpen] = useState(open);
  if (workflowCatalogOpen !== open) {
    setWorkflowCatalogOpen(open);
    setWorkflowCatalog(null);
  }
  const [imageDrafts, setImageDrafts] = useState<SessionImageDraft[]>(
    initialDraft?.imageDrafts ?? [],
  );
  const [dictationBusy, setDictationBusy] = useState(false);
  const [isPromptDragActive, setIsPromptDragActive] = useState(false);
  const [attachmentMessage, setAttachmentMessage] = useState<string | null>(null);
  const [linearDraftUrl, setLinearUrl] = useState(initialDraft?.linearDraftUrl ?? "");
  const [linearFieldOpen, setLinearFieldOpen] = useState(initialDraft?.linearFieldOpen ?? false);
  const [sessionOptionsOpen, setSessionOptionsOpen] = useState(false);
  const [githubRepositoryId, setGithubRepositoryId] = useState(
    initialDraft?.githubRepositoryId ?? "",
  );
  const [excludedStageIds, setExcludedStageIds] = useState<string[]>(
    initialDraft?.excludedStageIds ?? [],
  );
  const [manualOverrideChoice, setOverrideChoice] = useState<{
    scope: string;
    target: string;
  } | null>(initialDraft?.manualOverrideChoice ?? null);
  const overrideChoice = workflowLaunchRequested ? null : manualOverrideChoice;
  const [overrideReason, setOverrideReason] = useState(initialDraft?.overrideReason ?? "");
  const [linearError, setLinearError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(
    initialDraft?.errorMessage ?? null,
  );
  const [setupHref, setSetupHref] = useState<string | undefined>(initialDraft?.setupHref);
  const [submittingScopeKey, setSubmittingScopeKey] = useState<string | null>(null);
  const isSubmitting = submittingScopeKey !== null;
  const isSubmittingHere = submittingScopeKey === scopeKey;
  const [fieldsFactoryId, setFieldsFactoryId] = useState(targetFactoryId);
  if (fieldsFactoryId !== targetFactoryId) {
    setFieldsFactoryId(targetFactoryId);
    const restoringLaunch =
      initialDraft !== null && targetFactoryId === initialDraft.launchTarget?.factoryId;
    if (fieldsFactoryId !== undefined && !restoringLaunch) {
      setGithubRepositoryId("");
      setExcludedStageIds([]);
      setWorkflowActivationId("");
      setWorkflowCatalog(null);
      setDraftSpecification(false);
      setAutoApprovePlanStage(false);
      setOverrideChoice(null);
      setOverrideReason("");
      setLinearError(null);
      setErrorMessage(null);
      setSetupHref(undefined);
    }
  }
  const restoreAdjustmentsRef = useRef({
    invalidate: initialDraft?.invalidateOverride ?? false,
    reload: initialDraft?.reloadWorkflows ?? false,
  });
  useEffect(() => {
    const { invalidate, reload } = restoreAdjustmentsRef.current;
    if (invalidate) {
      setOverrideChoice((current) => (current ? { ...current, scope: "" } : null));
    }
    if (reload) {
      setWorkflowCatalog(null);
      setWorkflowOptionsRevision((revision) => revision + 1);
    }
  }, []);

  const repositoryCacheKey =
    targetFactoryId && destination.catalogReady
      ? { userId, workspaceId, factoryId: targetFactoryId }
      : null;
  const repositorySnapshot = useSessionRepositories(repositoryCacheKey);
  // Layout follows whether this factory's options are known at all, so a
  // background revalidation never collapses the form. Freshness is a separate
  // gate for submitting and attaching.
  const scopeOptionsLoaded = Boolean(
    targetFactoryId && repositorySnapshot.data?.factoryId === targetFactoryId,
  );
  const scopeOptionsReady = scopeOptionsLoaded && !repositorySnapshot.isStale;
  const linearIssueLinking =
    scopeOptionsLoaded && repositorySnapshot.data?.linearIssueLinking === true;
  const linearUrl = linearIssueLinking ? linearDraftUrl : "";
  const linearFieldVisible = linearIssueLinking && (linearFieldOpen || Boolean(linearDraftUrl));
  const submitShortcutHint = useSyncExternalStore(
    subscribeToNothing,
    () => sessionSubmitShortcutHint(navigator.platform),
    () => null,
  );
  const { enabled: dictationEnabled } = useDictationAvailability();
  const dictationSupported = useDictationSupported();
  const showDictation = dictationEnabled && dictationSupported;
  const factoryDefinitionDigest = repositorySnapshot.data?.factoryDefinitionDigest;
  const canDraftSpecification = repositorySnapshot.data?.canDraftSpecification === true;
  const canAutoApprovePlanStage = repositorySnapshot.data?.canAutoApprovePlanStage === true;
  const currentWorkflowCatalog =
    workflowCatalog?.factoryId === targetFactoryId &&
    workflowCatalog?.definitionDigest === factoryDefinitionDigest &&
    // Stale options keep the loaded workflows in place; starting waits for fresh ones.
    (!repositorySnapshot.isStale || workflowCatalog?.options)
      ? workflowCatalog
      : null;
  const workflowOptions = currentWorkflowCatalog?.options ?? [];
  const workflowOptionsError = currentWorkflowCatalog?.options === null;

  useEffect(() => {
    if (!open || !targetFactoryId || !factoryDefinitionDigest) return;
    const controller = new AbortController();
    void fetch(`${workflowAuthoringApiPath(workspaceId, targetFactoryId)}/intake-options`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Workflow options are unavailable.");
        const result = intakeOptionsSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        if (result.definitionDigest && result.definitionDigest !== factoryDefinitionDigest) {
          setWorkflowCatalog({
            factoryId: targetFactoryId,
            definitionDigest: factoryDefinitionDigest,
            options: null,
          });
          invalidateSessionRepositoryCache(workspaceId, targetFactoryId);
          return;
        }
        setWorkflowCatalog({
          factoryId: targetFactoryId,
          definitionDigest: result.definitionDigest ?? factoryDefinitionDigest,
          options: result.options,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setWorkflowCatalog({
            factoryId: targetFactoryId,
            definitionDigest: factoryDefinitionDigest,
            options: null,
          });
        }
      });
    return () => controller.abort();
  }, [open, targetFactoryId, factoryDefinitionDigest, workflowOptionsRevision, workspaceId]);
  const specificationUnavailable = draftSpecification && !canDraftSpecification;
  const specificationReadiness =
    "No eligible agent can draft a specification in this factory. Uncheck to start without one.";
  const repositoryOptions = repositorySnapshot.data?.repositoryOptions ?? [];
  const stageOptions = repositorySnapshot.data?.stageOptions ?? [];
  const excludedStageIdSet = new Set(excludedStageIds);
  const selectedStageIds = stageOptions
    .filter((stage) => factoryDefinitionDigest || !excludedStageIdSet.has(stage.id))
    .map((stage) => stage.id);
  const firstSelectedStageName = stageOptions.find(
    (stage) => stage.id === selectedStageIds[0],
  )?.name;
  const planStageOption = stageOptions.find((stage) => stage.slug === "plan");
  const planStageSelected = Boolean(
    planStageOption && selectedStageIds.includes(planStageOption.id),
  );
  const canAutoApproveSelectedPlan = canAutoApprovePlanStage && planStageSelected;
  const autoApprovePlanUnavailable =
    autoApprovePlanStage && (!canAutoApproveSelectedPlan || !!workflowActivationId);
  const hasBlockingAttachments = imageDrafts.some(
    (image) => image.status !== "ready" && image.status !== "local",
  );
  const hasActiveAttachmentOperation = imageDrafts.some(
    (image) => image.status === "uploading" || image.status === "removing",
  );

  useEffect(() => {
    const transferredAttachmentIds = transferredAttachmentIdsRef.current;
    const transferredPreviewUrls = transferredPreviewUrlsRef.current;
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      for (const image of imageDraftsRef.current) {
        if (!transferredPreviewUrls.has(image.previewUrl)) {
          URL.revokeObjectURL(image.previewUrl);
        }
        if (
          !sessionCommittedRef.current &&
          !attemptRef.current &&
          image.attachmentId &&
          !transferredAttachmentIds.has(image.attachmentId)
        ) {
          void deletePendingSessionAttachmentFromClient({
            attachmentId: image.attachmentId,
            workspaceId,
          }).catch(() => undefined);
        }
      }
    };
  }, [workspaceId]);

  function updateImageDrafts(
    update: SessionImageDraft[] | ((current: SessionImageDraft[]) => SessionImageDraft[]),
  ) {
    const next = typeof update === "function" ? update(imageDraftsRef.current) : update;
    imageDraftsRef.current = next;
    setImageDrafts(next);
  }

  function handleImageFiles(files: File[]) {
    if (!scopeOptionsReady || submitInFlightRef.current || attemptRef.current) return;
    const availableSlots = maxSessionAttachments - imageDraftsRef.current.length;
    if (availableSlots <= 0) {
      setAttachmentMessage("Add up to 5 images.");
      return;
    }

    const selectedFiles = files.slice(0, availableSlots);
    const rejectedFiles = selectedFiles.filter(
      (file) =>
        !allowedSessionAttachmentMimeTypes.includes(
          file.type as (typeof allowedSessionAttachmentMimeTypes)[number],
        ) ||
        file.size < 1 ||
        file.size > maxSessionAttachmentBytes,
    );
    const validFiles = selectedFiles.filter((file) => !rejectedFiles.includes(file));

    if (files.length > availableSlots) {
      setAttachmentMessage("You can add up to 5 images. Some files were skipped.");
    } else if (rejectedFiles.length > 0) {
      setAttachmentMessage("Use PNG, JPEG, or WebP images up to 4 MB each.");
    } else {
      setAttachmentMessage(null);
    }

    const drafts = validFiles.map((file) => ({
      clientId: crypto.randomUUID(),
      file,
      fileName: file.name || "Pasted image",
      previewUrl: URL.createObjectURL(file),
      sizeBytes: file.size,
      status: "uploading" as const,
    }));
    if (drafts.length === 0) return;

    updateImageDrafts((current) => [...current, ...drafts]);
    for (const draft of drafts) {
      void uploadImageDraft(draft.clientId, draft.file);
    }
  }

  async function uploadImageDraft(clientId: string, file: File) {
    // Start the lifetime before the request and renew a minute early, leaving
    // room for request latency before the server validates pending attachments.
    const refreshAfter = Date.now() + sessionAttachmentExpiryMs - 60_000;
    try {
      const uploaded = await uploadSessionAttachmentFromClient({ file, workspaceId });
      if (disposedRef.current) {
        void deletePendingSessionAttachmentFromClient({
          attachmentId: uploaded.id,
          workspaceId,
        }).catch(() => undefined);
        return;
      }
      updateImageDrafts((current) =>
        current.map((image) =>
          image.clientId === clientId
            ? {
                ...image,
                attachmentId: uploaded.id,
                refreshAfter,
                error: undefined,
                fileName: uploaded.fileName,
                sizeBytes: uploaded.sizeBytes,
                status: "ready",
              }
            : image,
        ),
      );
    } catch {
      updateImageDrafts((current) =>
        current.map((image) =>
          image.clientId === clientId
            ? {
                ...image,
                error: "Couldn’t upload this image.",
                status: "error",
              }
            : image,
        ),
      );
    }
  }

  function refreshExpiredImages(force = false) {
    const expired = imageDraftsRef.current.filter(
      (image) =>
        image.status === "local" ||
        (image.status === "ready" &&
          (force || (image.refreshAfter !== undefined && image.refreshAfter <= Date.now()))),
    );
    if (expired.length === 0) return false;
    const expiredIds = new Set(expired.map((image) => image.clientId));
    updateImageDrafts((current) =>
      current.map((image) =>
        expiredIds.has(image.clientId)
          ? { ...image, attachmentId: undefined, error: undefined, status: "uploading" }
          : image,
      ),
    );
    for (const image of expired) {
      if (image.attachmentId) {
        void deletePendingSessionAttachmentFromClient({
          attachmentId: image.attachmentId,
          workspaceId,
        }).catch(() => undefined);
      }
      void uploadImageDraft(image.clientId, image.file);
    }
    return true;
  }

  async function handleRemoveImage(clientId: string) {
    const image = imageDraftsRef.current.find((candidate) => candidate.clientId === clientId);
    if (!image) return;

    if (!image.attachmentId) {
      URL.revokeObjectURL(image.previewUrl);
      updateImageDrafts((current) =>
        current.filter((candidate) => candidate.clientId !== clientId),
      );
      return;
    }

    updateImageDrafts((current) =>
      current.map((candidate) =>
        candidate.clientId === clientId
          ? { ...candidate, error: undefined, status: "removing" }
          : candidate,
      ),
    );

    try {
      await deletePendingSessionAttachmentFromClient({
        attachmentId: image.attachmentId,
        workspaceId,
      });
      URL.revokeObjectURL(image.previewUrl);
      updateImageDrafts((current) =>
        current.filter((candidate) => candidate.clientId !== clientId),
      );
    } catch (error) {
      updateImageDrafts((current) =>
        current.map((candidate) =>
          candidate.clientId === clientId
            ? {
                ...candidate,
                error: error instanceof Error ? error.message : "Image removal failed.",
                status: "error",
              }
            : candidate,
        ),
      );
    }
  }

  function handleRetryImage(clientId: string) {
    const image = imageDraftsRef.current.find((candidate) => candidate.clientId === clientId);
    if (!image) return;
    if (image.attachmentId) {
      void handleRemoveImage(clientId);
      return;
    }

    updateImageDrafts((current) =>
      current.map((candidate) =>
        candidate.clientId === clientId
          ? { ...candidate, error: undefined, status: "uploading" }
          : candidate,
      ),
    );
    void uploadImageDraft(clientId, image.file);
  }

  function handleLinearBlur() {
    setLinearError(getLinearUrlError(linearUrl));
  }

  function handleLinearChange(value: string) {
    if (!linearIssueLinking) return;
    setLinearUrl(value);
    if (linearError) {
      setLinearError(getLinearUrlError(value));
    }
  }

  const hasLinearIssue = Boolean(extractLinearIssueId(linearUrl.trim()));
  const repositorySelectOptions = repositoryOptions.map((repository) => ({
    label: repository.fullName,
    value: repository.id,
  }));
  const defaultGithubRepositoryId = repositorySnapshot.data?.defaultGithubRepositoryId ?? null;
  const defaultRepositoryAvailable = repositoryOptions.some(
    (repository) => repository.id === defaultGithubRepositoryId,
  );
  const explicitRepositoryAvailable = repositoryOptions.some(
    (repository) => repository.id === githubRepositoryId,
  );
  let selectedGithubRepositoryId = "";
  if (explicitRepositoryAvailable) {
    selectedGithubRepositoryId = githubRepositoryId;
  } else if (!factoryDefinitionDigest || !githubRepositoryId) {
    selectedGithubRepositoryId = defaultRepositoryAvailable
      ? (defaultGithubRepositoryId ?? "")
      : factoryDefinitionDigest
        ? ""
        : (repositoryOptions[0]?.id ?? "");
  }
  const factoryRepositorySelectionRequired = Boolean(
    factoryDefinitionDigest && !selectedGithubRepositoryId,
  );
  const workflowRepositoryAvailable = Boolean(
    defaultGithubRepositoryId && selectedGithubRepositoryId === defaultGithubRepositoryId,
  );
  const eligibleWorkflowOptions = workflowRepositoryAvailable ? workflowOptions : [];
  const workflow = eligibleWorkflowOptions.find(
    (option) => option.activationId === workflowActivationId,
  );
  const workflowSelectionUnavailable =
    (workflowLaunchRequested || !!workflowActivationId) && !workflow;
  const overrideOptions = repositorySnapshot.data?.routingOverrideOptions;
  // Per-stage routing overrides one selected stage; session-wide routing is
  // decided by the first selected stage and overrides the whole session.
  const overrideStageScoped = overrideOptions?.stageScoped === true;
  const overrideScope = JSON.stringify([
    targetFactoryId,
    overrideOptions?.activationNumber,
    factoryDefinitionDigest,
    overrideStageScoped ? selectedStageIds : selectedStageIds[0],
    selectedGithubRepositoryId,
  ]);
  const overrideTargets =
    !draftSpecification &&
    !workflowActivationId &&
    factoryDefinitionDigest &&
    selectedGithubRepositoryId === defaultGithubRepositoryId &&
    overrideOptions
      ? overrideOptions.targets.filter(({ stageId }) =>
          overrideStageScoped
            ? selectedStageIds.includes(stageId)
            : stageId === selectedStageIds[0],
        )
      : [];
  const overrideTargetLabel = (target: OverrideTarget) =>
    routingTargetLabel(
      target,
      overrideStageScoped
        ? (stageOptions.find(({ id }) => id === target.stageId)?.name ?? "Selected")
        : undefined,
    );
  const overrideTarget =
    overrideChoice?.scope === overrideScope
      ? overrideTargets.find(
          (target) => routingTargetKey(target, overrideStageScoped) === overrideChoice.target,
        )
      : undefined;
  const overrideRequest = overrideTarget
    ? routingOverrideSchema.safeParse({
        expectedActivationNumber: overrideOptions?.activationNumber,
        ruleId: overrideTarget.ruleId,
        target: overrideTarget.target,
        reason: overrideReason,
        ...(overrideStageScoped ? { stageId: overrideTarget.stageId } : {}),
      })
    : null;
  const overrideNeedsSelection = overrideChoice !== null && !overrideTarget;
  const overrideBlocksSubmission = overrideChoice !== null && !overrideRequest?.success;

  function invalidateOverrideChoice() {
    setOverrideChoice((current) => (current ? { ...current, scope: "" } : null));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (dictationBusy) {
      setErrorMessage("Stop or cancel dictation before starting the session.");
      return;
    }

    if (
      submitInFlightRef.current ||
      draftSubmittedRef.current ||
      !destination.catalogReady ||
      launchConflictsWithRetry ||
      factoryConflictsWithRetry
    ) {
      return;
    }

    // A lost response may have committed and bound the images. Replay the exact
    // request before refreshing options or uploads that were valid at submission.
    if (unconfirmed && attemptRef.current) {
      const replayAttempt = attemptRef.current;
      if (onSubmitInBackground) {
        const draft = captureDraftState(replayAttempt.launchTarget);
        transferDraftOwnership(draft);
        onSubmitInBackground({
          draft,
          input: replayAttempt.input,
          launchKey: replayAttempt.launchKey,
          launchTarget: replayAttempt.launchTarget,
          replay: true,
          scopeKey: replayAttempt.scopeKey,
          snapshot: replayAttempt.snapshot,
          workflowLabel: replayAttempt.workflowLabel,
        });
        return;
      }
      await submitAttempt({ ...replayAttempt, scopeKey }, true);
      return;
    }

    if (!targetFactoryId) {
      setErrorMessage("Choose a factory before starting a session.");
      return;
    }

    if (!repositorySnapshot.data) {
      setErrorMessage("Wait for session options to load.");
      return;
    }

    if (!scopeOptionsReady) {
      setErrorMessage("Refresh session options first.");
      return;
    }

    if (factoryRepositorySelectionRequired) {
      setErrorMessage(
        repositoryOptions.length
          ? "Choose a writable factory repository."
          : "This factory needs a writable repository to start a session.",
      );
      return;
    }

    if (specificationUnavailable) return;
    if (autoApprovePlanUnavailable) return;
    if (workflowSelectionUnavailable) {
      setErrorMessage(
        workflowLaunchRequested
          ? "This published workflow is no longer available. Return to Workflows to choose another."
          : "Choose a current published workflow or the default pipeline.",
      );
      return;
    }
    if (overrideBlocksSubmission) {
      setErrorMessage(
        overrideNeedsSelection
          ? "Choose a routing override again or use the routing policy."
          : "Enter a reason for the routing override.",
      );
      return;
    }

    if (!prompt.trim() && !linearUrl.trim()) {
      setErrorMessage(
        linearIssueLinking ? "Enter a Linear issue URL or a prompt." : "Enter a prompt.",
      );
      return;
    }

    if (selectedStageIds.length === 0) {
      setErrorMessage("Select at least one stage.");
      return;
    }

    if (refreshExpiredImages()) {
      setErrorMessage("Uploading draft images. Start the session once they are ready.");
      return;
    }

    if (hasBlockingAttachments) {
      setErrorMessage("Wait for uploads or remove failed images.");
      return;
    }

    const nextLinearError = getLinearUrlError(linearUrl);
    if (nextLinearError) {
      setLinearError(nextLinearError);
      linearRef.current?.focus();
      return;
    }

    const launchTarget = currentLaunchTarget(targetFactoryId);
    const attempt: SessionCreationAttempt = {
      launchKey,
      launchTarget,
      recoverDraft: () => onReopen?.(launchTarget),
      scopeKey,
      workflowLabel: workflow?.label ?? defaultWorkflowOption.label,
      input: {
        attachmentIds: imageDrafts.map((image) => image.attachmentId!),
        ...(autoApprovePlanStage ? { autoApprovePlanStage: true } : {}),
        ...(draftSpecification ? { draftSpecification: true } : {}),
        ...(factoryDefinitionDigest ? { factoryDefinitionDigest } : {}),
        factoryId: targetFactoryId,
        githubRepositoryId: selectedGithubRepositoryId || null,
        linearIssueUrl: linearUrl.trim() || null,
        promptMd: prompt.trim(),
        requestId: crypto.randomUUID(),
        ...(overrideRequest?.success ? { routingOverride: overrideRequest.data } : {}),
        ...(workflow
          ? {
              workflowSelection: {
                workflowId: workflow.workflowId,
                activationId: workflow.activationId,
              },
            }
          : {}),
        selectedStageIds,
        title: null,
        workspaceId,
      },
      snapshot: {
        ...(targetFactoryName ? { factoryName: targetFactoryName } : {}),
        images: imageDrafts.map(({ clientId, fileName, previewUrl }) => ({
          clientId,
          fileName,
          previewUrl,
        })),
        linearIssueUrl: linearUrl.trim() || null,
        prompt: prompt.trim(),
        repositoryName:
          repositoryOptions.find((repository) => repository.id === selectedGithubRepositoryId)
            ?.fullName ?? null,
        stages: stageOptions
          .filter((stage) => selectedStageIds.includes(stage.id))
          .map(({ id, name }) => ({ id, name })),
        ...(overrideTarget && overrideRequest?.success
          ? {
              routingOverride: {
                label: overrideTargetLabel(overrideTarget),
                reason: overrideRequest.data.reason,
              },
            }
          : {}),
        title:
          (linearUrl.trim() ? extractLinearIssueId(linearUrl) : null) ||
          deriveSessionTitleFromPrompt(prompt),
      },
    };
    if (onSubmitInBackground) {
      const draft = captureDraftState(launchTarget);
      transferDraftOwnership(draft);
      onSubmitInBackground({
        draft,
        input: attempt.input,
        launchKey: attempt.launchKey,
        launchTarget: attempt.launchTarget,
        replay: false,
        scopeKey: attempt.scopeKey,
        snapshot: attempt.snapshot,
        workflowLabel: attempt.workflowLabel,
      });
      return;
    }
    await submitAttempt(attempt);
  }

  function currentLaunchTarget(factoryId: string): SessionCreationLaunchTarget {
    return {
      factoryId,
      returnTo: returnTo ?? null,
      workflowLaunchActivationId: workflowLaunchRequested
        ? (workflowLaunchActivationId ?? null)
        : null,
    };
  }

  function captureDraftState(
    launchTarget: SessionCreationLaunchTarget | null,
  ): RecoverableSessionDraft {
    return {
      canDiscardAttachments: false,
      errorMessage,
      excludedStageIds,
      githubRepositoryId,
      imageDrafts: imageDraftsRef.current,
      invalidateOverride: false,
      launchTarget,
      linearDraftUrl,
      linearFieldOpen,
      manualAutoApprovePlanStage,
      manualDraftSpecification,
      manualOverrideChoice,
      manualWorkflowActivationId,
      overrideReason,
      prompt,
      reloadWorkflows: false,
      setupHref,
      unconfirmedAttempt: unconfirmedAttempt
        ? {
            input: unconfirmedAttempt.input,
            launchKey: unconfirmedAttempt.launchKey,
            launchTarget: unconfirmedAttempt.launchTarget,
            scopeKey: unconfirmedAttempt.scopeKey,
            snapshot: unconfirmedAttempt.snapshot,
            workflowLabel: unconfirmedAttempt.workflowLabel,
          }
        : null,
    };
  }

  function transferDraftOwnership(draft: RecoverableSessionDraft) {
    for (const image of draft.imageDrafts) {
      if (image.attachmentId) transferredAttachmentIdsRef.current.add(image.attachmentId);
      transferredPreviewUrlsRef.current.add(image.previewUrl);
    }
    draftSubmittedRef.current = true;
  }

  function showPendingPreview(snapshot: PendingSessionSnapshot, replay = false) {
    if (!onPreviewChange) return;
    previewVisibleRef.current = true;
    const dismiss = () => {
      previewVisibleRef.current = false;
      onPreviewChange(null);
      if (sessionCommittedRef.current) {
        // Returning to the workspace also cancels a canonical route handoff
        // whose response has not arrived yet, preserving the current filters.
        router.replace(`${window.location.pathname}${window.location.search}`);
        onReset();
      }
    };
    onPreviewChange({
      content: <PendingSessionCreation snapshot={snapshot} onDismiss={dismiss} replay={replay} />,
      dismiss,
    });
    onClose("preview");
  }

  function keepDraftWithoutAttempt(attempt: SessionCreationAttempt) {
    const submittedIds = new Set(attempt.input.attachmentIds);
    if (submittedIds.size) {
      updateImageDrafts((current) =>
        current.map((image) =>
          image.attachmentId && submittedIds.has(image.attachmentId)
            ? { ...image, attachmentId: undefined, refreshAfter: undefined, status: "local" }
            : image,
        ),
      );
    }
    attemptRef.current = null;
    clearRecoveryToast();
    setUnconfirmedAttempt(null);
    setErrorMessage(null);
    setSetupHref(undefined);
  }

  async function submitAttempt(attempt: SessionCreationAttempt, replay = false) {
    clearRecoveryToast();
    attemptRef.current = attempt;
    setErrorMessage(null);
    setSetupHref(undefined);
    submitInFlightRef.current = true;
    setSubmittingScopeKey(attempt.scopeKey);
    showPendingPreview(attempt.snapshot, replay);
    try {
      const result = await createSessionFromClient(attempt.input);
      if (disposedRef.current) return;
      const scopeCurrent = dialogContextRef.current.scopeKey === attempt.scopeKey;
      sessionCommittedRef.current = scopeCurrent;
      const navigateToSession = scopeCurrent && (!onPreviewChange || previewVisibleRef.current);
      previewVisibleRef.current = false;
      // Keep the preview visible until the canonical route commits. Otherwise
      // the previous page flashes while Next loads the newly created session.
      if (!navigateToSession) onPreviewChange?.(null);
      if (scopeCurrent) {
        if (!onPreviewChange) onClose();
        if (!onPreviewChange || !navigateToSession) onReset();
      } else {
        keepDraftWithoutAttempt(attempt);
        submitInFlightRef.current = false;
        setSubmittingScopeKey(null);
      }
      if (navigateToSession) {
        startNavigation(result.canonicalUrl);
        router.push(result.canonicalUrl);
      }
    } catch (error) {
      if (disposedRef.current) return;
      const scopeCurrent = dialogContextRef.current.scopeKey === attempt.scopeKey;
      submitInFlightRef.current = false;
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      const status =
        error instanceof Error && "status" in error && typeof error.status === "number"
          ? error.status
          : undefined;
      const requestAlreadyCreated = code === "session_request_conflict";
      const knownRejection =
        error instanceof Error && "creationRejected" in error && error.creationRejected === true;
      const rejected =
        requestAlreadyCreated ||
        code === "session_options_changed" ||
        code === "session_attachments_changed" ||
        (!replay && knownRejection);
      setUnconfirmedAttempt(rejected ? null : attempt);
      if (requestAlreadyCreated) keepDraftWithoutAttempt(attempt);
      else if (rejected) attemptRef.current = null;
      if (isSessionOptionsChangedError(error)) {
        invalidateSessionRepositoryCache(workspaceId, attempt.input.factoryId);
        if (scopeCurrent && attempt.input.routingOverride) invalidateOverrideChoice();
        if (scopeCurrent && attempt.input.workflowSelection) {
          setWorkflowCatalog(null);
          setWorkflowOptionsRevision((revision) => revision + 1);
        }
      }
      if (
        attempt.input.routingOverride &&
        error instanceof Error &&
        "status" in error &&
        error.status === 403
      ) {
        invalidateSessionRepositoryCache(workspaceId, attempt.input.factoryId);
        if (scopeCurrent) invalidateOverrideChoice();
      }
      if (code === "factory_archived" || code === "factory_access_denied" || status === 404) {
        destination.reload();
      }
      if (
        scopeCurrent &&
        error instanceof Error &&
        "code" in error &&
        error.code === "session_attachments_changed" &&
        refreshExpiredImages(true)
      ) {
        setErrorMessage(
          "Refreshing changed or expired images. Start the session once they’re ready.",
        );
      } else if (scopeCurrent) {
        setErrorMessage(
          requestAlreadyCreated
            ? "A session was already created for that request. Check Sessions before starting another."
            : code === "session_options_changed"
              ? "Session options changed. Review the refreshed options, then start again."
              : rejected
                ? error instanceof Error
                  ? error.message
                  : "Couldn’t start the session."
                : knownRejection && error instanceof Error
                  ? `Couldn’t check the original request. A session may already exist. Your draft is still here. ${error.message}`
                  : "A session may already exist. Your draft is still here. Retry the original request.",
        );
        if (error instanceof Error && "setupHref" in error && typeof error.setupHref === "string") {
          setSetupHref(error.setupHref);
        }
      }
      setSubmittingScopeKey(null);
      const reopen = scopeCurrent && previewVisibleRef.current;
      const shouldOfferRecovery =
        rejected || !dialogContextRef.current.open || (onPreviewChange && !scopeCurrent);
      previewVisibleRef.current = false;
      onPreviewChange?.(null);
      if (reopen) onReopen?.();
      else if ((onPreviewChange || !scopeCurrent) && shouldOfferRecovery) {
        notifyResult({
          title: requestAlreadyCreated
            ? "A session was already created for that request."
            : "Check your session request",
          tone: "danger",
          duration: Infinity,
          action: {
            label: "Open draft",
            altText: "Recover the session creation draft",
            onClick: attempt.recoverDraft,
          },
        });
      }
    }
  }

  function handleDictationTranscript(transcript: string) {
    const textarea = promptRef.current;
    const focused = Boolean(textarea && document.activeElement === textarea);
    const insertion = insertDictatedText({
      currentValue: textarea?.value ?? prompt,
      transcript,
      selectionStart: focused && textarea ? textarea.selectionStart : null,
      selectionEnd: focused && textarea ? textarea.selectionEnd : null,
    });
    setPrompt(insertion.nextValue);
    requestAnimationFrame(() => {
      const target = promptRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(insertion.nextCaret, insertion.nextCaret);
    });
  }

  function handleFormKeyDown(event: React.KeyboardEvent<HTMLFormElement>) {
    if (!isSessionSubmitShortcut(event)) {
      return;
    }

    event.preventDefault();

    if (!isSubmitting) {
      event.currentTarget.requestSubmit();
    }
  }

  const visibleErrorMessage =
    launchConflictsWithRetry || factoryConflictsWithRetry ? null : errorMessage;
  const originalDraftAction = openOriginalDraft ? (
    <Button className="ui-button min-h-9" onClick={openOriginalDraft} type="button">
      Open original draft
    </Button>
  ) : null;
  const draftHasEdits = Boolean(
    prompt ||
    linearDraftUrl ||
    imageDrafts.length ||
    githubRepositoryId ||
    excludedStageIds.length ||
    manualAutoApprovePlanStage ||
    manualDraftSpecification ||
    manualWorkflowActivationId ||
    manualOverrideChoice,
  );
  useImperativeHandle(setAsideDraftRef, () => () => {
    if (!draftHasEdits) return null;
    const draft = captureDraftState(
      unconfirmedAttempt?.launchTarget ??
        (targetFactoryId ? currentLaunchTarget(targetFactoryId) : null),
    );
    // An upload this form will not see finish starts again when the draft reopens, and an
    // image being removed stays removed.
    draft.imageDrafts = draft.imageDrafts
      .filter((image) => image.status !== "removing")
      .map((image) => (image.status === "uploading" ? { ...image, status: "local" } : image));
    draft.canDiscardAttachments = !unconfirmed;
    transferDraftOwnership(draft);
    return draft;
  });
  const dialogDisabled = isSubmitting || unconfirmed;
  const atImageLimit = imageDrafts.length >= maxSessionAttachments;
  const canDropImages = scopeOptionsReady && !dialogDisabled && !atImageLimit;
  const showPromptDropTarget = isPromptDragActive && canDropImages;

  useEffect(() => {
    if (!open) setIsPromptDragActive(false);
  }, [open]);

  useEffect(() => {
    if (!isPromptDragActive) return;
    const clearDragState = () => setIsPromptDragActive(false);
    window.addEventListener("dragend", clearDragState);
    window.addEventListener("drop", clearDragState);
    return () => {
      window.removeEventListener("dragend", clearDragState);
      window.removeEventListener("drop", clearDragState);
    };
  }, [isPromptDragActive]);

  function handlePromptDragEnter(event: React.DragEvent<HTMLDivElement>) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    if (!canDropImages) return;
    setIsPromptDragActive(true);
  }

  function handlePromptDragOver(event: React.DragEvent<HTMLDivElement>) {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = canDropImages ? "copy" : "none";
    if (canDropImages && !isPromptDragActive) setIsPromptDragActive(true);
  }

  function handlePromptDragLeave(event: React.DragEvent<HTMLDivElement>) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setIsPromptDragActive(false);
  }

  function handlePromptDrop(event: React.DragEvent<HTMLDivElement>) {
    setIsPromptDragActive(false);
    const files = extractDroppedFiles(event.dataTransfer);
    if (files.length === 0 && !hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (!scopeOptionsReady || dialogDisabled) return;
    if (files.length > 0) handleImageFiles(files);
  }

  const factoryOptions = destination.factories;
  const factoryUnavailable = Boolean(factoryOptions?.length && destination.unavailable);
  const chooseFactory =
    destination.editable &&
    !!factoryOptions?.length &&
    (factoryOptions.length > 1 || !destination.factory);
  const fixedWorkflowLabel = factoryConflictsWithRetry
    ? undefined
    : unconfirmedAttempt && !launchConflictsWithRetry
      ? unconfirmedAttempt.workflowLabel
      : workflowLaunchRequested
        ? (workflowOptions.find(({ activationId }) => activationId === workflowLaunchActivationId)
            ?.label ?? "Workflow from this link")
        : undefined;
  const showWorkflowChoice =
    !unconfirmed &&
    !workflowLaunchRequested &&
    Boolean(workflowOptions.length || workflowActivationId || workflowOptionsError);
  const workflowNotice =
    unconfirmed ||
    (!fixedWorkflowLabel && !showWorkflowChoice) ? null : workflowLaunchActivationId === null ? (
      <>This workflow link is invalid. Return to Workflows and open a new launch.</>
    ) : workflowLaunchRequested && repositorySnapshot.data && !defaultRepositoryAvailable ? (
      <>This workflow needs the factory’s default repository, which is unavailable.</>
    ) : factoryDefinitionDigest && selectedGithubRepositoryId && !workflowRepositoryAvailable ? (
      <>Choose the factory’s default repository to use a published workflow.</>
    ) : workflowOptionsError ? (
      <>
        Published workflows are unavailable.{" "}
        <button
          type="button"
          className="underline underline-offset-4"
          onClick={() => setWorkflowOptionsRevision((revision) => revision + 1)}
        >
          Reload workflows
        </button>
      </>
    ) : workflowSelectionUnavailable ? (
      <>
        {workflowLaunchRequested && (!repositorySnapshot.data || repositorySnapshot.isStale)
          ? "Checking the factory’s current session options…"
          : factoryDefinitionDigest && targetFactoryId && !currentWorkflowCatalog
            ? "Loading current workflows…"
            : workflowLaunchRequested
              ? "This published workflow is no longer available. Return to Workflows to choose another."
              : "The selected workflow changed. Choose a current workflow or the default pipeline."}
      </>
    ) : null;
  // A repository with no alternative is a fact about the destination, so it
  // sits beside the factory instead of taking a row in the form.
  const fixedRepository =
    targetFactoryId && repositorySnapshot.data?.factoryId === targetFactoryId
      ? fixedRepositoryOption(repositorySelectOptions, selectedGithubRepositoryId)
      : undefined;
  const showStageStepper = Boolean(
    scopeOptionsLoaded && repositorySnapshot.data && factoryDefinitionDigest,
  );
  const repositoryField = repositoryCacheKey ? (
    <RepositoryField
      disabled={dialogDisabled}
      cacheKey={repositoryCacheKey}
      hideFixedRepository={Boolean(fixedRepository)}
      onValueChange={(repositoryId) => {
        if (repositoryId !== selectedGithubRepositoryId) invalidateOverrideChoice();
        setGithubRepositoryId(repositoryId);
      }}
      options={repositorySelectOptions}
      selectedGithubRepositoryId={selectedGithubRepositoryId}
      snapshot={repositorySnapshot}
    />
  ) : null;
  const stagesSummary =
    selectedStageIds.length === stageOptions.length
      ? stageOptions.length === 1
        ? "1 stage selected"
        : `All ${stageOptions.length} stages`
      : selectedStageIds.length === 0
        ? "No stages selected"
        : `${selectedStageIds.length} of ${stageOptions.length} stages`;
  // Phones collapse the optional settings behind one row; its summary names the current choices.
  const sessionOptionsSummary = !repositorySnapshot.data
    ? repositorySnapshot.error
      ? "Session options unavailable"
      : "Loading session options…"
    : [
        // The refresh notice sits inside the collapsed options; name it so a
        // blocked Start session explains itself on phones.
        repositorySnapshot.isStale
          ? repositorySnapshot.isRefreshing
            ? "Refreshing session options…"
            : "Session options may be out of date"
          : null,
        fixedRepository
          ? null
          : (repositorySelectOptions.find(({ value }) => value === selectedGithubRepositoryId)
              ?.label ??
            (repositorySelectOptions.length ? "Choose a repository" : "No repository")),
        showWorkflowChoice
          ? (eligibleWorkflowOptions.find(
              ({ activationId }) => activationId === workflowActivationId,
            )?.label ?? defaultWorkflowOption.label)
          : null,
        stageOptions.length ? stagesSummary : null,
        draftSpecification ? "Draft a specification" : null,
        autoApprovePlanStage ? "Auto-approve Plan" : null,
        overrideTarget ? "Routing override" : null,
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isSubmittingHere && !hasActiveAttachmentOperation) onClose();
      }}
    >
      <DialogContent
        bodyClassName="mt-3 flex min-h-0 flex-col"
        className="flex w-[min(39rem,calc(100vw_-_var(--overlay-gutter-inline)_-_var(--overlay-gutter-inline-end)))] flex-col overflow-hidden max-sm:[&>.ui-dialog-close]:size-11"
        dismissible={!isSubmittingHere && !hasActiveAttachmentOperation}
        title={
          <span className="type-section-title block sm:text-[24px] sm:leading-8">New session</span>
        }
        variant="sheet"
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          // An open select (factory, repository, workflow, routing) handles its own Escape; on
          // phones it is a sheet over this one, so Escape must close only that sheet.
          if (
            document.getElementById(factoryFieldId)?.getAttribute("aria-expanded") === "true" ||
            document.querySelector(
              '[role="dialog"] [aria-haspopup="listbox"][aria-expanded="true"]',
            )
          ) {
            event.preventDefault();
          }
        }}
        onOpenAutoFocus={(event) => {
          if (visibleErrorMessage) {
            event.preventDefault();
            errorRef.current?.focus();
          } else if (destination.editable && event.currentTarget instanceof HTMLElement) {
            event.preventDefault();
            const factoryField =
              event.currentTarget.querySelector<HTMLElement>(`#${factoryFieldId}`) ?? null;
            const focusTarget =
              factoryField ?? (targetFactoryName ? promptRef.current : null) ?? event.currentTarget;
            focusTarget.focus({ preventScroll: true });
          }
        }}
      >
        <form
          className="flex min-h-0 flex-col"
          onInvalidCapture={() => setSessionOptionsOpen(true)}
          onKeyDown={handleFormKeyDown}
          onSubmit={handleSubmit}
        >
          <div
            className="space-y-4 overflow-y-auto overscroll-contain px-1 pt-0.5 pb-4"
            data-select-scroll-boundary
            onFocusCapture={(event) => {
              const body = event.currentTarget;
              if (!body.contains(event.target)) return;
              const bodyRect = body.getBoundingClientRect();
              const focusedRect = event.target.getBoundingClientRect();
              const topDelta = focusedRect.top - bodyRect.top;
              if (topDelta < 0 || focusedRect.height > bodyRect.height) {
                body.scrollTop += topDelta;
              } else if (focusedRect.bottom > bodyRect.bottom) {
                body.scrollTop += Math.min(focusedRect.bottom - bodyRect.bottom, topDelta);
              }
            }}
          >
            {launchConflictsWithRetry && !factoryConflictsWithRetry ? (
              <div className="space-y-2 rounded-content border border-warning/25 bg-warning-soft px-3 py-2">
                <p className="text-sm text-warning" role="status">
                  An earlier request may already have created a session.
                  {openOriginalDraft
                    ? " Open its draft to retry."
                    : " Close this link and reopen New session to retry it."}
                </p>
                {originalDraftAction}
              </div>
            ) : null}
            {visibleErrorMessage ? (
              <div
                aria-live="polite"
                id="create-session-error"
                role="status"
                ref={errorRef}
                tabIndex={-1}
                className="rounded-content border border-danger/25 bg-danger-soft px-3 py-3 text-sm text-danger focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <p>{visibleErrorMessage}</p>
                {setupHref ? (
                  <Link className="mt-1 inline-block underline" href={setupHref}>
                    Open setup
                  </Link>
                ) : null}
              </div>
            ) : null}
            {chooseFactory || targetFactoryName || fixedWorkflowLabel || fixedRepository ? (
              <div className="grid min-w-0 gap-2 rounded-content border border-border bg-control-hover px-3 py-2.5 focus-within:border-accent">
                <div
                  className={cn(
                    "grid min-w-0 gap-x-4 gap-y-2.5",
                    (fixedRepository || fixedWorkflowLabel) && "sm:grid-cols-2",
                  )}
                >
                  {chooseFactory ? (
                    <SelectField
                      aria-describedby={
                        factoryUnavailable ? "session-factory-unavailable" : undefined
                      }
                      aria-required="true"
                      disabled={hasActiveAttachmentOperation}
                      fallbackLabel="Choose a factory"
                      id={factoryFieldId}
                      label="Factory"
                      onValueChange={(id) => {
                        destination.choose(id);
                        if (factoryOptions.length === 1) {
                          requestAnimationFrame(() =>
                            fixedFactoryRef.current?.focus({ preventScroll: true }),
                          );
                        }
                      }}
                      options={factoryOptions.map(({ id, name }) => ({ label: name, value: id }))}
                      triggerClassName="min-h-11 sm:min-h-9"
                      value={destination.factory?.id ?? ""}
                      wrap
                    />
                  ) : targetFactoryName ? (
                    <dl className="min-w-0 space-y-0.5" ref={fixedFactoryRef} tabIndex={-1}>
                      <dt className="type-label text-muted">Factory</dt>
                      <dd className="flex min-w-0 items-start gap-2 type-body font-semibold">
                        <FactoryIcon className="mt-[3px] text-muted" />
                        <span className="min-w-0 wrap-anywhere">{targetFactoryName}</span>
                      </dd>
                    </dl>
                  ) : null}
                  {fixedRepository ? (
                    <dl className="min-w-0 space-y-0.5">
                      <dt className="type-label text-muted">Repository</dt>
                      <dd
                        className={cn(
                          "flex min-w-0 items-start gap-2 type-code",
                          chooseFactory && "sm:min-h-9 sm:items-center",
                        )}
                      >
                        <GitHubIcon
                          className={cn("mt-0.5 text-muted", chooseFactory && "sm:mt-0")}
                        />
                        <span className="min-w-0 wrap-anywhere">{fixedRepository.label}</span>
                      </dd>
                    </dl>
                  ) : null}
                  {fixedWorkflowLabel ? (
                    <dl className="min-w-0 space-y-0.5">
                      <dt className="type-label text-muted">Workflow</dt>
                      <dd className="type-body font-semibold wrap-anywhere">
                        {fixedWorkflowLabel}
                      </dd>
                    </dl>
                  ) : null}
                </div>
                {fixedWorkflowLabel && workflowNotice ? (
                  <p
                    className="max-w-[65ch] border-t border-border pt-2 type-secondary text-warning"
                    role="status"
                  >
                    {workflowNotice}
                  </p>
                ) : null}
              </div>
            ) : null}
            {destination.editable ? (
              destination.isLoading ? (
                <p aria-busy="true" className="text-sm text-muted" role="status">
                  Loading factories…
                </p>
              ) : destination.error ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  role="alert"
                >
                  <p>Couldn’t load factories.</p>
                  <Button className="ui-button" onClick={destination.reload} type="button">
                    Reload factories
                  </Button>
                </div>
              ) : destination.factories?.length === 0 ? (
                <p className="text-sm text-muted" role="status">
                  You can’t start a session in any active factory. Ask a workspace admin for access.
                </p>
              ) : factoryUnavailable ? (
                <p className="text-sm text-warning" id="session-factory-unavailable" role="status">
                  You can’t start a session in this factory. Choose another.
                </p>
              ) : null
            ) : null}
            {factoryConflictsWithRetry ? (
              <div className="space-y-2 rounded-content border border-warning/25 bg-warning-soft px-3 py-2">
                <p className="text-sm text-warning" role="status">
                  A session may already exist in{" "}
                  {unconfirmedAttempt.snapshot.factoryName ?? "the original factory"}.
                  {!launchConflictsWithRetry &&
                  factoryOptions?.some(({ id }) => id === unconfirmedAttempt.input.factoryId)
                    ? " Select that factory above to retry."
                    : originalDraftAction
                      ? null
                      : " Return to the original draft to retry."}
                </p>
                {originalDraftAction}
                {destination.editable && scopeOptionsReady && targetFactoryId ? (
                  <>
                    <p className="text-sm text-warning">
                      Starting from this draft makes a separate request. The earlier session may
                      still exist.
                    </p>
                    <Button
                      className="ui-button min-h-9"
                      disabled={isSubmitting}
                      onClick={() => {
                        keepDraftWithoutAttempt(unconfirmedAttempt);
                        requestAnimationFrame(() => promptRef.current?.focus());
                      }}
                      type="button"
                    >
                      Use draft in this factory
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
            {!scopeOptionsLoaded ? repositoryField : null}
            <div className="space-y-2">
              <label className="text-[15px] font-semibold text-foreground" htmlFor="session-prompt">
                Prompt
              </label>
              <div
                className="ui-composer relative"
                data-drag-active={showPromptDropTarget ? "true" : undefined}
                onDragEnter={handlePromptDragEnter}
                onDragLeave={handlePromptDragLeave}
                onDragOver={handlePromptDragOver}
                onDrop={handlePromptDrop}
              >
                {showPromptDropTarget ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center"
                  >
                    <span className="rounded-full border border-accent bg-sheet px-3 py-1 text-xs font-medium text-accent">
                      Drop images to attach
                    </span>
                  </div>
                ) : null}
                <textarea
                  id="session-prompt"
                  disabled={dialogDisabled}
                  aria-describedby={visibleErrorMessage ? "create-session-error" : undefined}
                  autoComplete="off"
                  autoFocus={!visibleErrorMessage && !destination.editable}
                  name="prompt"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  onPaste={(event) => {
                    const files = Array.from(event.clipboardData.items)
                      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
                      .map((item) => item.getAsFile())
                      .filter((file): file is File => file !== null);
                    if (files.length > 0) handleImageFiles(files);
                  }}
                  className="min-h-28 text-[15px] leading-6 max-sm:h-[clamp(7rem,calc(var(--wallie-visual-viewport-height)_-_26rem),16rem)]"
                  placeholder="Describe the work…"
                  ref={promptRef}
                />
                {scopeOptionsLoaded || showDictation ? (
                  <SessionImageAttachments
                    actions={
                      <>
                        {linearIssueLinking && !linearFieldVisible ? (
                          <button
                            className="ui-composer-action"
                            disabled={dialogDisabled}
                            onClick={() => {
                              setLinearFieldOpen(true);
                              requestAnimationFrame(() => linearRef.current?.focus());
                            }}
                            ref={linkLinearRef}
                            type="button"
                          >
                            <LinearIcon className="size-3.5" />
                            Link Linear issue
                          </button>
                        ) : null}
                      </>
                    }
                    disabled={dialogDisabled || !scopeOptionsReady}
                    images={imageDrafts}
                    maxImages={maxSessionAttachments}
                    onFiles={handleImageFiles}
                    onRemove={(clientId) => void handleRemoveImage(clientId)}
                    onRetry={handleRetryImage}
                    trailingActions={
                      showDictation ? (
                        <DictationButton
                          active={open}
                          disabled={dialogDisabled}
                          onBusyChange={setDictationBusy}
                          onTranscript={handleDictationTranscript}
                        />
                      ) : null
                    }
                  />
                ) : null}
              </div>
              {scopeOptionsLoaded && attachmentMessage ? (
                <p className="text-xs text-warning" role="status">
                  {attachmentMessage}
                </p>
              ) : null}
            </div>
            {linearFieldVisible ? (
              <div className="space-y-2">
                <label
                  className="flex items-center gap-1.5 text-sm font-semibold text-foreground"
                  htmlFor="session-linear"
                >
                  <LinearIcon className="size-3.5 text-muted" />
                  Linear issue URL
                </label>
                <div className="flex items-stretch gap-2">
                  <input
                    id="session-linear"
                    disabled={dialogDisabled}
                    aria-invalid={Boolean(linearError)}
                    aria-describedby={
                      [
                        linearError ? "session-linear-error" : null,
                        visibleErrorMessage ? "create-session-error" : null,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    autoComplete="off"
                    name="linearUrl"
                    spellCheck={false}
                    value={linearUrl}
                    onChange={(event) => handleLinearChange(event.target.value)}
                    onBlur={handleLinearBlur}
                    className="ui-input min-w-0 flex-1"
                    placeholder="https://linear.app/…"
                    ref={linearRef}
                    type="url"
                  />
                  <button
                    aria-label="Remove Linear issue"
                    className="ui-icon-button size-10 shrink-0 self-center"
                    disabled={dialogDisabled}
                    onClick={() => {
                      setLinearUrl("");
                      setLinearError(null);
                      setLinearFieldOpen(false);
                      requestAnimationFrame(() => linkLinearRef.current?.focus());
                    }}
                    type="button"
                  >
                    <XIcon />
                  </button>
                </div>
                {hasLinearIssue && !prompt.trim() ? (
                  <p className="type-secondary text-muted">
                    Wallie will use the issue description.
                  </p>
                ) : null}
                {linearError ? (
                  <p className="text-xs text-danger" id="session-linear-error" role="alert">
                    {linearError}
                  </p>
                ) : null}
              </div>
            ) : scopeOptionsLoaded && !linearIssueLinking && linearDraftUrl.trim() ? (
              <p className="type-secondary text-muted" role="status">
                The Linear link stays in this draft but won’t be sent to this factory.
              </p>
            ) : null}

            <SessionOptionsDisclosure
              collapsible={scopeOptionsLoaded}
              id="session-options"
              onOpenChange={setSessionOptionsOpen}
              open={sessionOptionsOpen}
              summary={sessionOptionsSummary}
            >
              {scopeOptionsLoaded ? repositoryField : null}

              {showWorkflowChoice ? (
                <div className="min-w-0 space-y-2">
                  <SelectField
                    disabled={
                      isSubmitting ||
                      draftSpecification ||
                      autoApprovePlanStage ||
                      overrideChoice !== null ||
                      ((!factoryDefinitionDigest ||
                        repositorySnapshot.isStale ||
                        !workflowRepositoryAvailable) &&
                        !workflowActivationId)
                    }
                    emptyOption={defaultWorkflowOption}
                    label="Workflow"
                    labelClassName="text-sm font-medium"
                    onValueChange={setWorkflowActivationId}
                    options={[
                      ...(workflowSelectionUnavailable
                        ? [
                            {
                              disabled: true,
                              label: "Choose a current workflow",
                              value: workflowActivationId,
                            },
                          ]
                        : []),
                      ...eligibleWorkflowOptions.map(({ activationId, label }) => ({
                        label,
                        value: activationId,
                      })),
                    ]}
                    value={workflowActivationId}
                    wrap
                  />
                  {workflowNotice ? (
                    <p className="type-secondary text-warning" role="status">
                      {workflowNotice}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {showStageStepper ? (
                <div className="space-y-2">
                  <p className="text-sm font-medium" id="session-stages-label">
                    Stages
                  </p>
                  <ol
                    aria-labelledby="session-stages-label"
                    className="flex flex-wrap items-center gap-x-1.5 gap-y-2"
                  >
                    {stageOptions.map((stage, index) => (
                      <li className="flex min-w-0 items-center gap-1.5" key={stage.id}>
                        {index > 0 ? <ArrowRightIcon className="size-3.5 text-muted" /> : null}
                        <span className="flex min-w-0 items-center gap-1.5 rounded-control border border-border bg-sheet py-1 ps-1 pe-2.5 text-[13px] font-medium">
                          <span
                            aria-hidden="true"
                            className="grid size-5 shrink-0 place-items-center rounded-full bg-control-muted type-annotation font-semibold text-muted tabular-nums"
                          >
                            {index + 1}
                          </span>
                          <span className="min-w-0 wrap-anywhere">{stage.name}</span>
                          {index === 0 && draftSpecification ? (
                            <span className="rounded-full bg-accent-soft px-1.5 type-annotation font-semibold text-accent">
                              Spec
                            </span>
                          ) : null}
                          {stage.slug === "plan" && autoApprovePlanStage ? (
                            <span className="rounded-full bg-accent-soft px-1.5 type-annotation font-semibold text-accent">
                              Auto-approve
                            </span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : scopeOptionsLoaded && repositorySnapshot.data && stageOptions.length === 0 ? (
                <p role="status">
                  This pipeline has no stages. Ask a workspace admin to configure it.
                </p>
              ) : scopeOptionsLoaded && repositorySnapshot.data ? (
                <MultiSelectField
                  description="Uncheck stages to skip them."
                  disabled={dialogDisabled || repositorySnapshot.isStale}
                  emptyMessage="This pipeline has no stages. Ask a workspace admin to configure it."
                  error={selectedStageIds.length === 0 ? "Select at least one stage." : undefined}
                  id="session-stages"
                  label="Stages"
                  onValuesChange={(values) => {
                    const selected = new Set(values);
                    setExcludedStageIds(
                      stageOptions
                        .filter((stage) => !selected.has(stage.id))
                        .map((stage) => stage.id),
                    );
                  }}
                  options={stageOptions.map((stage) => ({
                    description: stage.description || undefined,
                    label: stage.name,
                    value: stage.id,
                  }))}
                  summary={stagesSummary}
                  values={selectedStageIds}
                />
              ) : null}

              {!workflowLaunchRequested && (canDraftSpecification || draftSpecification) ? (
                <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm text-foreground">
                  <input
                    aria-describedby="session-specification-description"
                    aria-labelledby="session-specification-label"
                    checked={draftSpecification}
                    className="mt-1 size-4 shrink-0 accent-accent"
                    disabled={
                      isSubmitting ||
                      unconfirmed ||
                      overrideChoice !== null ||
                      !!workflowActivationId ||
                      (repositorySnapshot.isStale && !draftSpecification)
                    }
                    onChange={(event) => setDraftSpecification(event.target.checked)}
                    type="checkbox"
                  />
                  <span>
                    <span id="session-specification-label">
                      Draft a specification in the first stage
                    </span>
                    <span
                      id="session-specification-description"
                      className={
                        specificationUnavailable
                          ? "mt-1 block text-xs text-danger"
                          : "mt-1 block text-xs text-muted"
                      }
                      role={specificationUnavailable ? "alert" : undefined}
                    >
                      {specificationUnavailable
                        ? specificationReadiness
                        : overrideChoice
                          ? "Use the routing policy to draft a specification."
                          : `${firstSelectedStageName ?? "The first stage"} writes a specification without changing code and can ask you clarifying questions.${showStageStepper ? "" : " No stage is added."}`}
                    </span>
                  </span>
                </label>
              ) : null}
              {!workflowLaunchRequested &&
              (canAutoApproveSelectedPlan || manualAutoApprovePlanStage) ? (
                <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm text-foreground">
                  <input
                    aria-describedby="session-auto-approve-plan-description"
                    aria-labelledby="session-auto-approve-plan-label"
                    checked={manualAutoApprovePlanStage}
                    className="mt-1 size-4 shrink-0 accent-accent"
                    disabled={
                      isSubmitting ||
                      unconfirmed ||
                      !!workflowActivationId ||
                      (repositorySnapshot.isStale && !manualAutoApprovePlanStage)
                    }
                    onChange={(event) => setAutoApprovePlanStage(event.target.checked)}
                    type="checkbox"
                  />
                  <span>
                    <span id="session-auto-approve-plan-label">Auto-approve Plan stage</span>
                    <span
                      id="session-auto-approve-plan-description"
                      className={
                        autoApprovePlanUnavailable
                          ? "mt-1 block text-xs text-danger"
                          : "mt-1 block text-xs text-muted"
                      }
                      role={autoApprovePlanUnavailable ? "alert" : undefined}
                    >
                      {autoApprovePlanUnavailable
                        ? workflowActivationId
                          ? "Use the default pipeline to auto-approve the Plan stage."
                          : "Select the Plan stage or uncheck auto-approval."
                        : `${planStageOption?.name ?? "Plan"} is approved automatically when it finishes.`}
                    </span>
                  </span>
                </label>
              ) : null}
              {overrideTargets.length || overrideChoice ? (
                <fieldset className="min-w-0 space-y-3 rounded-content border border-border p-3">
                  <legend className="px-1 text-sm font-medium">Routing override</legend>
                  <SelectField
                    disabled={isSubmitting || unconfirmed || repositorySnapshot.isStale}
                    emptyOption={{ label: "Use routing policy", value: "" }}
                    label={
                      overrideStageScoped ? "Routing for one stage" : "Routing for this session"
                    }
                    labelClassName="text-sm font-medium"
                    onValueChange={(target) => {
                      if (target) setOverrideChoice({ scope: overrideScope, target });
                      else {
                        setOverrideChoice(null);
                        setOverrideReason("");
                      }
                    }}
                    options={[
                      ...(overrideNeedsSelection
                        ? [{ disabled: true, label: "Choose again", value: "review" }]
                        : []),
                      ...overrideTargets.map((target) => ({
                        label: overrideTargetLabel(target),
                        value: routingTargetKey(target, overrideStageScoped),
                      })),
                    ]}
                    value={
                      overrideTarget
                        ? routingTargetKey(overrideTarget, overrideStageScoped)
                        : overrideNeedsSelection
                          ? "review"
                          : ""
                    }
                    wrap
                  />
                  {overrideStageScoped ? (
                    <p className="type-secondary text-muted">
                      This factory routes each stage by the rule for its own slug. An override
                      replaces that choice for the stage it names; other stages keep the policy.
                    </p>
                  ) : null}
                  {overrideNeedsSelection && !unconfirmed ? (
                    <p className="type-secondary text-warning" role="status">
                      Choose a routing override again or use the routing policy.
                    </p>
                  ) : null}
                  {overrideTarget ? (
                    <label className="block space-y-1.5">
                      <span className="block text-sm font-medium">Reason for override</span>
                      <textarea
                        className="ui-textarea w-full"
                        disabled={isSubmitting || unconfirmed || repositorySnapshot.isStale}
                        maxLength={500}
                        onChange={(event) => setOverrideReason(event.target.value)}
                        required
                        rows={2}
                        value={overrideReason}
                      />
                    </label>
                  ) : null}
                </fieldset>
              ) : null}
            </SessionOptionsDisclosure>
          </div>
          <DialogFooter className="mt-0 shrink-0 flex-wrap items-center border-t border-border pt-3 max-sm:mt-0 max-sm:items-stretch">
            {draftHasEdits ? (
              <button
                type="button"
                disabled={dialogDisabled || hasActiveAttachmentOperation}
                onClick={() => {
                  onClose();
                  onReset();
                }}
                className="me-auto min-h-11 rounded-content px-0.5 text-[13px] text-muted underline max-sm:mx-auto underline-offset-2 hover:text-danger focus-visible:outline-2 focus-visible:outline-offset-2 disabled:no-underline sm:min-h-9"
              >
                Discard draft
              </button>
            ) : null}
            <Button
              type="button"
              disabled={isSubmittingHere || hasActiveAttachmentOperation}
              onClick={() => onClose()}
              className="ui-button min-h-11 max-sm:hidden sm:min-h-9"
            >
              Close
            </Button>
            <Button
              type="submit"
              aria-keyshortcuts={SESSION_SUBMIT_KEY_SHORTCUTS}
              disabled={
                dictationBusy ||
                (unconfirmed
                  ? isSubmitting ||
                    !destination.catalogReady ||
                    launchConflictsWithRetry ||
                    factoryConflictsWithRetry
                  : specificationUnavailable ||
                    autoApprovePlanUnavailable ||
                    workflowSelectionUnavailable ||
                    overrideBlocksSubmission ||
                    isCreateSessionSubmitDisabled({
                      hasRepositoryResult:
                        scopeOptionsReady &&
                        repositorySnapshot.data !== null &&
                        !factoryRepositorySelectionRequired,
                      hasBlockingAttachments,
                      isRepositoryStale: repositorySnapshot.isStale,
                      isSubmitting,
                      linearUrl,
                      prompt,
                      selectedStageCount: selectedStageIds.length,
                      stageCount: stageOptions.length,
                    }))
              }
              className="ui-button-primary min-h-11 max-sm:h-12 sm:min-h-9"
            >
              <ActionButtonLabel
                idle={unconfirmed ? "Retry original request" : "Start session"}
                pending={isSubmittingHere}
                pendingLabel={unconfirmed ? "Retrying…" : "Starting…"}
              />
              {submitShortcutHint ? (
                <ShortcutHint className="ms-2" keys={[submitShortcutHint]} tone="on-primary" />
              ) : null}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type RepositoryFieldProps = {
  disabled?: boolean;
  cacheKey: SessionRepositoryCacheKey;
  /** Set when the caller already shows the only available repository. */
  hideFixedRepository?: boolean;
  onValueChange: (value: string) => void;
  options: Array<{ label: string; value: string }>;
  selectedGithubRepositoryId: string;
  snapshot: SessionRepositorySnapshot;
};

export function RepositoryField({
  disabled = false,
  cacheKey,
  hideFixedRepository = false,
  onValueChange,
  options,
  selectedGithubRepositoryId,
  snapshot,
}: RepositoryFieldProps) {
  function retry() {
    void retrySessionRepositories(cacheKey).catch(() => undefined);
  }

  if (!snapshot.data && snapshot.isLoading) {
    return (
      <div
        aria-busy="true"
        aria-live="polite"
        className="rounded-content border border-border bg-control-muted px-3 py-2 text-xs text-muted"
        role="status"
      >
        Loading session options…
      </div>
    );
  }

  if (!snapshot.data && snapshot.error) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-content border border-warning/20 bg-warning-soft px-3 py-2 text-xs text-warning"
        role="alert"
      >
        <span>
          {snapshot.error}
          {snapshot.setupHref ? (
            <>
              {" "}
              <Link className="underline" href={snapshot.setupHref}>
                Open setup
              </Link>
            </>
          ) : null}
        </span>
        <Button className="ui-button min-h-8" disabled={disabled} onClick={retry} type="button">
          Retry session options
        </Button>
      </div>
    );
  }

  if (!snapshot.data) {
    return (
      <div aria-live="polite" className="text-xs text-muted" role="status">
        Loading session options…
      </div>
    );
  }

  const fixedRepository = fixedRepositoryOption(options, selectedGithubRepositoryId);
  if (fixedRepository && hideFixedRepository && !snapshot.isStale) return null;
  return (
    <div className="space-y-2">
      {fixedRepository && hideFixedRepository ? null : fixedRepository ? (
        <dl className="space-y-1">
          <dt className="text-sm font-medium">Repository</dt>
          <dd className="text-sm text-muted wrap-anywhere">{fixedRepository.label}</dd>
        </dl>
      ) : options.length > 0 ? (
        <SelectField
          disabled={disabled}
          fallbackLabel="Choose a repository"
          label="Repository"
          options={options}
          onValueChange={onValueChange}
          value={selectedGithubRepositoryId}
        />
      ) : (
        <div
          aria-live="polite"
          className="rounded-content border border-border bg-control-muted px-3 py-2 text-xs text-muted"
          role="status"
        >
          {snapshot.data.factoryDefinitionDigest
            ? "This factory needs a writable repository to start a session."
            : "This session will start without a repository."}
        </div>
      )}

      {snapshot.isStale ? (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-content border border-warning/20 bg-warning-soft px-3 py-2 text-xs text-warning"
          role={snapshot.error ? "alert" : "status"}
        >
          <span>
            {snapshot.isRefreshing
              ? "Refreshing session options…"
              : snapshot.error
                ? `Session options may be out of date. ${snapshot.error}`
                : "Session options may be out of date."}
            {snapshot.setupHref ? (
              <>
                {" "}
                <Link className="underline" href={snapshot.setupHref}>
                  Open setup
                </Link>
              </>
            ) : null}
          </span>
          {!snapshot.isRefreshing ? (
            <Button className="ui-button min-h-8" disabled={disabled} onClick={retry} type="button">
              Refresh session options
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
