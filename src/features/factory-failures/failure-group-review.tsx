"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select";
import { useSavedValue } from "@/features/settings/use-saved-value";
import {
  failureCohortReviewResultSchema,
  maxFailureCohortSplitRuns,
  type FailureCohortReview,
} from "@/lib/factory-failures/cohort-contracts";
import { cn } from "@/lib/utils";

/*
 * The decisions on one failure group: rename, split and dismiss (the review
 * endpoint) and request a diagnosis (the diagnoses endpoint). Their controls
 * sit in different parts of the page (the header, the verdict, step 3), so
 * one provider holds the shared state and each control reads it.
 */

type ReviewInput =
  | { action: "label"; label: string }
  | { action: "dismiss" }
  | { action: "split"; membershipDigest: string; selectedRunIds: string[] };

const errorResponse = z.object({ error: z.string() });

export type SplitPage = {
  digest: string;
  runs: { id: string; label: string; detail?: string }[];
  firstPage: string | null;
  nextPage: string | null;
};

export type DiagnosisAgents = {
  agents: DiagnosisAgent[];
  truncated: boolean;
  unavailable: boolean;
};

export type DiagnosisAgent = { promptRevisionId: string; label: string; isDefault: boolean };

const diagnosisStatuses = [
  "queued",
  "claimed",
  "running",
  "completed",
  "invalid_result",
  "provider_unavailable",
  "timeout",
  "budget_exhausted",
  "canceled",
  "lease_expired",
  "authorization_revoked",
  "evidence_unavailable",
] as const;
type DiagnosisStatus = (typeof diagnosisStatuses)[number];

const diagnosisResponse = z.object({
  diagnosis: z.object({ diagnosis_id: z.string(), status: z.enum(diagnosisStatuses) }),
});

const diagnosisMessages: Record<DiagnosisStatus, string> = {
  queued: "Diagnosis queued. This page updates while it runs.",
  claimed: "Diagnosis queued. This page updates while it runs.",
  running: "Diagnosis running. It usually takes about a minute.",
  completed: "The diagnosis finished. Proposals drafted from it appear in Improvements.",
  invalid_result: "The diagnosis returned a result Wallie couldn’t use. Request another.",
  provider_unavailable: "The inference provider was unavailable. Request another diagnosis.",
  timeout: "The diagnosis ran out of time. Request another.",
  budget_exhausted: "The diagnosis ran out of budget. Request another.",
  canceled: "The diagnosis was canceled.",
  lease_expired: "The diagnosis stopped before it finished. Request another.",
  authorization_revoked: "Access changed while the diagnosis ran. Request another.",
  evidence_unavailable: "The evidence was no longer available, so the diagnosis stopped.",
};

const activeDiagnosis = new Set<DiagnosisStatus>(["queued", "claimed", "running"]);
const POLL_MS = 3_000;
const MAX_POLLS = 60;
/** A request that hasn't answered by then is treated as failed and can be retried. */
const REQUEST_TIMEOUT_MS = 15_000;
const READ_TIMEOUT_MS = 10_000;

type DiagnosisState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "error"; message: string }
  | { kind: "requested"; id: string; status: DiagnosisStatus; stalled: boolean };

type Message = { text: string; error: boolean; action: ReviewInput["action"] };

type ActionsContext = {
  label: string | null;
  busy: boolean;
  conflict: boolean;
  saving: ReviewInput["action"] | null;
  refreshing: boolean;
  message: Message | null;
  setMessage: (message: Message | null) => void;
  submit: (input: ReviewInput) => Promise<boolean>;
  reload: () => void;
  split: SplitPage | null;
  splitOpen: boolean;
  setSplitOpen: (open: boolean) => void;
  splitPanelId: string;
  diagnosis: DiagnosisState;
  agents: DiagnosisAgent[];
  agentsTruncated: boolean;
  agentsUnavailable: boolean;
  inconclusive: boolean;
  requestDiagnosis: (promptRevisionId: string) => Promise<void>;
};

const Context = createContext<ActionsContext | null>(null);

function useActions() {
  const value = useContext(Context);
  if (!value) throw new Error("Failure group controls need FailureGroupActions.");
  return value;
}

function isFinished(status: DiagnosisStatus) {
  return !activeDiagnosis.has(status);
}

export function FailureGroupActions({
  children,
  endpoint,
  diagnosisEndpoint,
  diagnosisReadEndpoint,
  revision: serverRevision,
  label: serverLabel,
  split,
  agents = [],
  agentsTruncated = false,
  agentsUnavailable = false,
  inconclusive = false,
}: {
  children: ReactNode;
  /** The review endpoint (rename, split, dismiss). */
  endpoint: string;
  /** POST here to request a diagnosis for this group. */
  diagnosisEndpoint?: string;
  /** GET `${diagnosisReadEndpoint}/${id}` reads one diagnosis. */
  diagnosisReadEndpoint?: string;
  revision: number;
  label: string | null;
  split: SplitPage | null;
  agents?: DiagnosisAgent[];
  agentsTruncated?: boolean;
  /** The agent list couldn't be read, which is not the same as having none. */
  agentsUnavailable?: boolean;
  inconclusive?: boolean;
}) {
  const router = useRouter();
  // A saved change returns the group's new review revision and name, so the
  // controls unlock at once while the page refreshes in the background.
  const [review, saveReview] = useSavedValue({
    revision: serverRevision,
    label: serverLabel,
    canReview: true,
  });
  const { revision, label, canReview } = review;
  const [saving, setSaving] = useState<ReviewInput["action"] | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const [message, setMessage] = useState<Message | null>(null);
  const [conflict, setConflict] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [diagnosis, setDiagnosis] = useState<DiagnosisState>({ kind: "idle" });
  const splitPanelId = useId();
  const previous = useRef<{ payload: string; requestId: string } | null>(null);
  const previousDiagnosis = useRef<{ promptRevisionId: string; requestId: string } | null>(null);
  // Dismissing or splitting closes review of this group until the page shows its new state.
  const busy = saving !== null || refreshing || !canReview;

  function refresh() {
    startRefresh(() => router.refresh());
  }

  async function submit(input: ReviewInput) {
    const payload = JSON.stringify({ ...input, revision });
    const requestId =
      previous.current?.payload === payload ? previous.current.requestId : crypto.randomUUID();
    previous.current = { payload, requestId };
    const command: FailureCohortReview = { ...input, expectedRevision: revision, requestId };
    setSaving(input.action);
    setMessage(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const error = errorResponse.safeParse(result);
        if (response.status === 409) setConflict(true);
        setMessage({
          text: error.success ? error.data.error : "Could not save the change to this group.",
          error: true,
          action: input.action,
        });
        return false;
      }
      const saved = failureCohortReviewResultSchema.parse(result).review;
      previous.current = null;
      setMessage({
        text:
          input.action === "label"
            ? "Name saved."
            : input.action === "split"
              ? "Group split."
              : "Group dismissed.",
        error: false,
        action: input.action,
      });
      if (input.action === "split") setSplitOpen(false);
      saveReview({ revision: saved.revision, label: saved.label, canReview: saved.can_review });
      return true;
    } catch {
      setMessage({
        text: "Could not confirm the change was saved. Retry the same change.",
        error: true,
        action: input.action,
      });
      return false;
    } finally {
      setSaving(null);
    }
  }

  async function requestDiagnosis(promptRevisionId: string) {
    if (!diagnosisEndpoint) return;
    // Retrying the same choice reuses the request ID, so a response lost in
    // transit can't queue a second diagnosis.
    const requestId =
      previousDiagnosis.current?.promptRevisionId === promptRevisionId
        ? previousDiagnosis.current.requestId
        : crypto.randomUUID();
    previousDiagnosis.current = { promptRevisionId, requestId };
    setDiagnosis({ kind: "sending" });
    try {
      // Bounded, so the dialog can't stay stuck on a request that never
      // answers. A timeout lands in the catch below, which keeps the request
      // ID because the server may have accepted it.
      const response = await fetch(diagnosisEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, promptRevisionId }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const error = errorResponse.safeParse(result);
        const hint =
          response.status === 422
            ? " Check that the workspace has an approved inference profile and the factory has an active definition."
            : response.status === 409
              ? " A diagnosis for this group may already be running."
              : "";
        // A refusal proves nothing was queued, so the next attempt is a new
        // request. A server error doesn't, so a retry keeps the same ID.
        if (response.status < 500) previousDiagnosis.current = null;
        setDiagnosis({
          kind: "error",
          message: `${error.success ? error.data.error : "Could not request the diagnosis."}${hint}`,
        });
        return;
      }
      const { diagnosis: receipt } = diagnosisResponse.parse(result);
      previousDiagnosis.current = null;
      setDiagnosis({
        kind: "requested",
        id: receipt.diagnosis_id,
        status: receipt.status,
        stalled: false,
      });
    } catch {
      setDiagnosis({
        kind: "error",
        message: "Could not confirm the diagnosis was requested. Retry with the same agent.",
      });
    }
  }

  const requestedId = diagnosis.kind === "requested" ? diagnosis.id : null;
  const requestedStatus = diagnosis.kind === "requested" ? diagnosis.status : null;
  // A completed diagnosis may have drafted proposals: reload the server data
  // once so the lifecycle and proposal counts catch up.
  useEffect(() => {
    if (requestedStatus === "completed") router.refresh();
  }, [requestedId, requestedStatus, router]);
  // The read limit is per diagnosis, so a status change doesn't start a fresh
  // allowance of reads for the same one.
  const pollCount = useRef<{ id: string; reads: number } | null>(null);
  useEffect(() => {
    if (!requestedId || !requestedStatus || !diagnosisReadEndpoint) return;
    if (isFinished(requestedStatus)) return;
    if (pollCount.current?.id !== requestedId) pollCount.current = { id: requestedId, reads: 0 };
    const count = pollCount.current;
    if (count.reads >= MAX_POLLS) {
      // The allowance ran out on the read that brought this status.
      setDiagnosis((state) =>
        state.kind === "requested" && !state.stalled ? { ...state, stalled: true } : state,
      );
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      count.reads += 1;
      try {
        // Each read has a deadline; one that times out counts as a failed
        // read, and the next tick retries the same diagnosis.
        const response = await fetch(`${diagnosisReadEndpoint}/${requestedId}`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
        });
        if (response.ok) {
          const { diagnosis: receipt } = diagnosisResponse.parse(await response.json());
          if (controller.signal.aborted) return;
          if (receipt.status !== requestedStatus) {
            setDiagnosis({
              kind: "requested",
              id: receipt.diagnosis_id,
              status: receipt.status,
              stalled: false,
            });
            return;
          }
        }
      } catch {
        // A failed or timed-out read is retried on the next tick; the request itself stands.
      }
      if (controller.signal.aborted) return;
      if (count.reads >= MAX_POLLS) {
        setDiagnosis((state) => (state.kind === "requested" ? { ...state, stalled: true } : state));
        return;
      }
      timer = setTimeout(poll, POLL_MS);
    }
    timer = setTimeout(poll, POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [diagnosisReadEndpoint, requestedId, requestedStatus]);

  return (
    <Context.Provider
      value={{
        label,
        busy,
        conflict,
        saving,
        refreshing,
        message,
        setMessage,
        submit,
        reload: () => {
          previous.current = null;
          setConflict(false);
          setMessage(null);
          refresh();
        },
        split,
        splitOpen,
        setSplitOpen,
        splitPanelId,
        diagnosis,
        agents,
        agentsTruncated,
        agentsUnavailable,
        inconclusive,
        requestDiagnosis,
      }}
    >
      {children}
    </Context.Provider>
  );
}

/* ------------------------------------------------------------------ rename */

export function RenameGroupButton({ currentName }: { currentName: string }) {
  const { busy, conflict, label, message, reload, refreshing, saving, setMessage, submit } =
    useActions();
  const [open, setOpen] = useState(false);
  const inputId = useId();
  const error = message?.action === "label" && message.error ? message : null;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("label") ?? "").trim();
    if (!value) {
      setMessage({ text: "Enter a name.", error: true, action: "label" });
      return;
    }
    if (await submit({ action: "label", label: value })) setOpen(false);
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (saving === "label") return;
        setOpen(next);
        if (next && message?.action === "label") setMessage(null);
      }}
      open={open}
    >
      <DialogTrigger asChild>
        <Button className="ui-button" type="button">
          Rename group
        </Button>
      </DialogTrigger>
      <DialogContent
        description="The name shows in the list and on this page. Renaming doesn’t change which runs are in the group."
        title="Rename group"
      >
        <form className="space-y-3" noValidate onSubmit={save}>
          <label className="type-label grid gap-1.5" htmlFor={inputId}>
            Group name
            <input
              className="ui-input w-full"
              defaultValue={label ?? ""}
              disabled={busy || conflict}
              id={inputId}
              maxLength={120}
              name="label"
              placeholder={currentName}
            />
          </label>
          {error ? (
            <div className="space-y-2">
              <p className="type-secondary" role="alert">
                {error.text}
              </p>
              {conflict ? (
                <Button className="ui-button" disabled={refreshing} onClick={reload} type="button">
                  Reload group
                </Button>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button className="ui-button" disabled={saving === "label"} type="button">
                Cancel
              </Button>
            </DialogClose>
            <Button className="ui-button-primary" disabled={busy || conflict} type="submit">
              <ActionButtonLabel
                idle="Save name"
                pending={saving === "label"}
                pendingLabel="Saving…"
              />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------- diagnosis */

function DiagnosisStatusText({ state }: { state: DiagnosisState }) {
  if (state.kind === "requested") {
    return (
      <p className="type-secondary" role="status">
        {state.stalled
          ? "The diagnosis is still running. Reload the page later and check Improvements for proposals."
          : diagnosisMessages[state.status]}
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <p className="type-secondary" role="alert">
        {state.message}
      </p>
    );
  }
  return null;
}

export function DiagnosisButton({
  primary = false,
  improvementsHref,
  agentsHref,
}: {
  primary?: boolean;
  improvementsHref: string;
  agentsHref: string;
}) {
  const { agents, agentsTruncated, agentsUnavailable, diagnosis, inconclusive, requestDiagnosis } =
    useActions();
  const [open, setOpen] = useState(false);
  // The pick holds only while the agent list still offers it: a refresh can
  // replace the options, and then the default (or first) agent is used.
  const [picked, setChoice] = useState<string | null>(null);
  const offered = (id: string | null) =>
    id !== null && agents.some((agent) => agent.promptRevisionId === id);
  const choice =
    picked !== null && offered(picked)
      ? picked
      : ((agents.find((agent) => agent.isDefault) ?? agents[0])?.promptRevisionId ?? "");
  const sending = diagnosis.kind === "sending";
  // A finished diagnosis that failed can be requested again; a queued,
  // running or completed one is shown instead.
  const showing =
    diagnosis.kind === "requested" &&
    (!isFinished(diagnosis.status) || diagnosis.status === "completed");

  return (
    <Dialog onOpenChange={(next) => !sending && setOpen(next)} open={open}>
      <DialogTrigger asChild>
        <Button
          className={primary ? "ui-button-primary" : "ui-button px-2.5 py-1 text-xs"}
          type="button"
        >
          {showing ? "View diagnosis" : "Request diagnosis"}
        </Button>
      </DialogTrigger>
      <DialogContent
        description="An agent reads up to 12 of the most recent sessions with evidence and looks for likely causes. It doesn’t change the factory; any proposals it drafts appear in Improvements."
        title="Request a diagnosis"
      >
        {showing ? (
          <div className="space-y-3">
            <DiagnosisStatusText state={diagnosis} />
            {diagnosis.status === "completed" ? (
              <Link className="ui-link-action" href={improvementsHref} prefetch={false}>
                Improvements for this group
              </Link>
            ) : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button className="ui-button" type="button">
                  Close
                </Button>
              </DialogClose>
            </DialogFooter>
          </div>
        ) : agents.length ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (offered(choice)) void requestDiagnosis(choice);
            }}
          >
            <SelectField
              disabled={sending}
              label="Diagnosing agent"
              labelClassName="type-label"
              name="promptRevisionId"
              onValueChange={setChoice}
              options={agents.map((agent) => ({
                label: agent.label,
                value: agent.promptRevisionId,
              }))}
              required
              value={choice}
            />
            <p className="type-secondary text-muted">
              Uses the agent’s latest prompt revision.
              {agentsTruncated ? " Only the first 50 agents by name are listed." : ""}
            </p>
            {inconclusive ? (
              <p className="type-secondary text-muted">
                This group is inconclusive, so the diagnosis may not be able to name a cause.
              </p>
            ) : null}
            <DiagnosisStatusText state={diagnosis} />
            <DialogFooter>
              <DialogClose asChild>
                <Button className="ui-button" disabled={sending} type="button">
                  Cancel
                </Button>
              </DialogClose>
              <Button className="ui-button-primary" disabled={sending || !choice} type="submit">
                <ActionButtonLabel
                  idle="Request diagnosis"
                  pending={sending}
                  pendingLabel="Requesting…"
                />
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-3">
            <p className="type-secondary" role={agentsUnavailable ? "alert" : undefined}>
              {agentsUnavailable
                ? "The agents that can run a diagnosis couldn’t be loaded. Reload the page to try again."
                : agentsTruncated
                  ? "A diagnosis needs an agent with a saved prompt, and none of the first 50 agents by name has one."
                  : "A diagnosis needs an agent with a saved prompt, and this factory has none yet."}
            </p>
            <ButtonLink className="ui-button" href={agentsHref} prefetch={false}>
              Open agents
            </ButtonLink>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The diagnosis line in step 3, once one was requested from this page. */
export function DiagnosisProgress() {
  const { diagnosis } = useActions();
  if (diagnosis.kind !== "requested") return null;
  return (
    <div className="border-t border-border px-4 py-3 sm:px-5">
      <DiagnosisStatusText state={diagnosis} />
    </div>
  );
}

/* ----------------------------------------------------------------- dismiss */

export function DismissGroupButton() {
  const { busy, conflict, message, saving, setMessage, submit } = useActions();
  const [open, setOpen] = useState(false);
  return (
    <DestructiveConfirmationDialog
      actionDisabled={busy || conflict}
      actionLabel="Dismiss group"
      description="This closes review for the group. Run evidence stays available."
      errorMessage={message?.action === "dismiss" && message.error ? message.text : null}
      onConfirm={() =>
        void submit({ action: "dismiss" }).then((saved) => {
          if (saved) setOpen(false);
        })
      }
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setMessage(null);
      }}
      open={open}
      pending={saving === "dismiss"}
      pendingLabel="Dismissing…"
      title="Dismiss this failure group?"
      trigger={
        <Button className="ui-button px-2.5 py-1 text-xs" disabled={busy || conflict} type="button">
          Dismiss group
        </Button>
      }
    />
  );
}

/* ------------------------------------------------------------------- split */

export function SplitToggle() {
  const { busy, conflict, splitOpen, setSplitOpen, splitPanelId } = useActions();
  return (
    <Button
      aria-controls={splitPanelId}
      aria-expanded={splitOpen}
      className="ui-button px-2.5 py-1 text-xs"
      disabled={busy || conflict}
      onClick={() => setSplitOpen(!splitOpen)}
      type="button"
    >
      Select runs
    </Button>
  );
}

/**
 * The run checklist for a split. It stays mounted while hidden so a selection
 * made on one evidence page survives paging to the next.
 */
export function SplitPanel() {
  const { busy, conflict, saving, split, splitOpen, splitPanelId, submit } = useActions();
  if (!split) return null;
  return (
    <div className={cn("border-t border-border", !splitOpen && "hidden")} id={splitPanelId}>
      <SplitForm
        disabled={busy || conflict}
        key={split.digest}
        onSubmit={(input) => void submit(input)}
        saving={saving === "split"}
        split={split}
      />
    </div>
  );
}

function SplitForm({
  split,
  disabled,
  saving,
  onSubmit,
}: {
  split: SplitPage;
  disabled: boolean;
  saving: boolean;
  onSubmit: (input: Extract<ReviewInput, { action: "split" }>) => void;
}) {
  const [selected, setSelected] = useState<Map<string, string>>(() => new Map());
  const labelPrefix = useId();

  function changeSelection(run: { id: string; label: string }, checked: boolean) {
    setSelected((previous) => {
      const next = new Map(previous);
      if (checked && next.size < maxFailureCohortSplitRuns) next.set(run.id, run.label);
      if (!checked) next.delete(run.id);
      return next;
    });
  }

  return (
    <form
      className="space-y-3 p-4 sm:p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !selected.size) return;
        onSubmit({
          action: "split",
          membershipDigest: split.digest,
          selectedRunIds: [...selected.keys()].sort(),
        });
      }}
    >
      <fieldset className="space-y-2" disabled={disabled}>
        <legend className="type-secondary mb-2 text-muted">
          The runs you select form one group and the rest form another. Selections stay checked
          across pages. Splitting closes review on this group; its evidence is kept.
        </legend>
        {!split.runs.length ? (
          <p className="type-secondary text-muted">No runs to select on this page.</p>
        ) : null}
        {split.runs.map((run, index) => (
          <label
            className="type-secondary flex min-h-10 items-center gap-2 break-words"
            key={run.id}
          >
            <input
              aria-labelledby={`${labelPrefix}-${index}`}
              checked={selected.has(run.id)}
              disabled={selected.size === maxFailureCohortSplitRuns && !selected.has(run.id)}
              onChange={(event) => changeSelection(run, event.target.checked)}
              type="checkbox"
              value={run.id}
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="block" id={`${labelPrefix}-${index}`}>
                {run.label}
              </span>
              {run.detail ? (
                <span className="type-annotation block text-muted">{run.detail}</span>
              ) : null}
            </span>
          </label>
        ))}
      </fieldset>
      {split.firstPage || split.nextPage ? (
        <nav aria-label="Split run pages" className="flex flex-wrap gap-2">
          {split.firstPage ? (
            <ButtonLink className="ui-button" href={split.firstPage} scroll={false}>
              First runs page
            </ButtonLink>
          ) : null}
          {split.nextPage ? (
            <ButtonLink className="ui-button" href={split.nextPage} scroll={false}>
              More runs
            </ButtonLink>
          ) : null}
        </nav>
      ) : null}
      <p aria-live="polite" className="type-secondary text-muted">
        {selected.size} {selected.size === 1 ? "run" : "runs"} selected
        {selected.size === maxFailureCohortSplitRuns ? " (maximum per split)" : ""}
      </p>
      {selected.size ? (
        <ul aria-label="Selected runs across pages" className="space-y-1">
          {[...selected].map(([id, label]) => (
            <li
              className="type-secondary flex flex-wrap items-center gap-x-3 break-words [overflow-wrap:anywhere]"
              key={id}
            >
              {label}
              <button
                aria-label={`Remove ${label} from selection`}
                className="min-h-8 underline underline-offset-4 hover:text-muted"
                disabled={disabled}
                onClick={() => changeSelection({ id, label }, false)}
                type="button"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button className="ui-button-primary" disabled={disabled || !selected.size} type="submit">
        <ActionButtonLabel idle="Split group" pending={saving} pendingLabel="Splitting…" />
      </Button>
    </form>
  );
}

/** The outcome of a split, or of a rename once its dialog has closed. */
export function ReviewOutcome() {
  const { conflict, message, refreshing, reload } = useActions();
  // Dismissal and rename errors are shown inside their dialogs. Once a dialog
  // closes on a conflict, the reload still has to be reachable here.
  const shown =
    message && message.action !== "dismiss" && !(message.action === "label" && message.error);
  if (!shown && !conflict) return null;
  return (
    <div className="space-y-2 border-t border-border px-4 py-3 sm:px-5">
      <p className="type-secondary" role={shown && !message.error ? "status" : "alert"}>
        {shown ? message.text : "This group changed. Reload it before making another change."}
      </p>
      {conflict ? (
        <Button className="ui-button" disabled={refreshing} onClick={reload} type="button">
          Reload group
        </Button>
      ) : null}
    </div>
  );
}
