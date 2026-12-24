"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsSubheadingClass } from "@/features/settings/settings-ui";
import {
  MAX_RUN_RETENTION_DAYS,
  retentionChangedCode,
  runRetentionResponseSchema,
  runRetentionSchema,
  type RunRetention,
} from "@/lib/run-exports/contracts";

const retentionFields = [
  { key: "transcriptDays", label: "Transcript", content: "Transcripts" },
  { key: "evidenceDays", label: "Validation evidence", content: "Validation evidence" },
  { key: "contextDays", label: "Historical context", content: "Historical context" },
] as const;

type RetentionDraft = Record<keyof RunRetention, string>;
const retentionNumber = new Intl.NumberFormat();
const limitColumns =
  "min-w-0 grid-cols-2 items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_minmax(7rem,.55fr)_minmax(7rem,.55fr)]";

function factoryRunRetentionUrl(workspaceId: string, factoryId: string) {
  return `/api/workspaces/${workspaceId}/factories/${factoryId}/run-retention`;
}

function formatLimit(days: number | null) {
  if (days === null) return "Keep indefinitely";
  return `${retentionNumber.format(days)} ${days === 1 ? "day" : "days"}`;
}

function tightenedFields(saved: RunRetention, next: RunRetention) {
  return retentionFields.filter(({ key }) => {
    const previous = saved[key];
    const limit = next[key];
    return limit !== null && (previous === null || limit < previous);
  });
}

function toDraft(policy: RunRetention): RetentionDraft {
  return {
    transcriptDays: policy.transcriptDays === null ? "" : String(policy.transcriptDays),
    evidenceDays: policy.evidenceDays === null ? "" : String(policy.evidenceDays),
    contextDays: policy.contextDays === null ? "" : String(policy.contextDays),
  };
}

function sameDraft(left: RetentionDraft, right: RetentionDraft) {
  return retentionFields.every(({ key }) => left[key] === right[key]);
}

async function loadRetention(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error();
  return runRetentionResponseSchema.parse(await response.json()).retention;
}

/**
 * Saved-vs-draft run retention limits for one factory. Self-contained: it needs
 * only the workspace and factory; it renders on the factory's Policies page.
 * Remount it (`key={factoryId}`) when the factory changes.
 */
export function FactoryRunRetentionControls({
  factoryId,
  factoryName,
  headerAction,
  onDirtyChange,
  onSaved,
  workspaceId,
}: {
  factoryId: string;
  factoryName: string;
  /** Rendered beside the heading, e.g. a factory picker. */
  headerAction?: ReactNode;
  /**
   * Called whenever the draft starts or stops differing from the saved limits,
   * so a page-level leave guard can protect unsaved edits.
   */
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: () => void;
  workspaceId: string;
}) {
  const url = factoryRunRetentionUrl(workspaceId, factoryId);
  const [draft, setDraft] = useState<RetentionDraft | null>(null);
  const [savedPolicy, setSavedPolicy] = useState<RunRetention | null>(null);
  const [policyToConfirm, setPolicyToConfirm] = useState<RunRetention | null>(null);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [review, setReview] = useState<"changed" | "unconfirmed" | "reloaded" | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const hintId = useId();
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  const needsReload = review === "changed" || review === "unconfirmed";
  const dirty = Boolean(draft && savedPolicy && !sameDraft(draft, toDraft(savedPolicy)));
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (needsReload) reloadButtonRef.current?.focus();
    else if (review === "reloaded") saveButtonRef.current?.focus();
  }, [needsReload, review]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const retention = await loadRetention(url, controller.signal);
        if (!controller.signal.aborted) {
          setSavedPolicy(retention);
          setDraft(toDraft(retention));
        }
      } catch {
        if (!controller.signal.aborted) {
          setMessage({ kind: "error", text: "Couldn’t load the saved retention limits." });
        }
      }
    }

    void load();
    return () => controller.abort();
  }, [url, revision]);

  async function reloadSavedLimits() {
    if (!draft || !savedPolicy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const retention = await loadRetention(url);
      const previous = toDraft(savedPolicy);
      const reloaded = toDraft(retention);
      for (const { key } of retentionFields) {
        if (draft[key] !== previous[key]) reloaded[key] = draft[key];
      }
      setSavedPolicy(retention);
      setDraft(reloaded);
      setReview("reloaded");
    } catch {
      setMessage({
        kind: "error",
        text: "Couldn’t reload the saved limits. Your edits are still here.",
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save(policy: RunRetention, confirmShortening: boolean) {
    if (!savedPolicy || needsReload || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expected: savedPolicy, retention: policy, confirmShortening }),
      });
      if (response.status === 409) {
        const receipt: unknown = await response.json();
        if (
          receipt &&
          typeof receipt === "object" &&
          "code" in receipt &&
          receipt.code === retentionChangedCode
        ) {
          setPolicyToConfirm(null);
          setReview("changed");
          return;
        }
      }
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        setMessage({
          kind: "error",
          text:
            response.status === 401
              ? "Sign in to Wallie, then try again."
              : response.status === 403
                ? "Only workspace owners and admins can save retention limits."
                : `${factoryName} isn’t available. Choose an active factory and try again.`,
        });
        return;
      }
      if (!response.ok) throw new Error();
      const { retention } = runRetentionResponseSchema.parse(await response.json());
      if (!retentionFields.every(({ key }) => policy[key] === retention[key])) throw new Error();
      setSavedPolicy(retention);
      setDraft(toDraft(retention));
      setPolicyToConfirm(null);
      setReview(null);
      onSaved?.();
      setMessage({
        kind: "success",
        text: `Retention saved for ${factoryName}. The worker will apply it to eligible content.`,
      });
    } catch {
      setPolicyToConfirm(null);
      setReview("unconfirmed");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !savedPolicy || policyToConfirm || needsReload || inFlight.current) return;
    setMessage(null);
    const policy = runRetentionSchema.safeParse({
      transcriptDays: draft.transcriptDays === "" ? null : Number(draft.transcriptDays),
      evidenceDays: draft.evidenceDays === "" ? null : Number(draft.evidenceDays),
      contextDays: draft.contextDays === "" ? null : Number(draft.contextDays),
    });
    if (!policy.success) {
      setMessage({
        kind: "error",
        text: "Enter whole days within the allowed range, or leave the field blank.",
      });
      return;
    }
    if (tightenedFields(savedPolicy, policy.data).length > 0) {
      setPolicyToConfirm(policy.data);
    } else {
      void save(policy.data, false);
    }
  }

  const tightened =
    savedPolicy && policyToConfirm ? tightenedFields(savedPolicy, policyToConfirm) : [];
  const expiresExports = tightened.some(({ key }) => key !== "contextDays");

  return (
    <div className="ui-sheet min-w-0 space-y-4 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_18rem] space-y-1">
          <h3 className={settingsSubheadingClass}>Retention</h3>
          <p className="max-w-[72ch] text-[13px] leading-5 text-muted">
            These limits apply to runs in{" "}
            <span className="font-semibold text-foreground">{factoryName}</span>. Each factory keeps
            its own limits. Wallie keeps required validation evidence for unarchived sessions.
            Historical context limits can permanently delete older document revisions and unimported
            proposals from finished runs. Current document text stays available while its source is
            active.
          </p>
        </div>
        {headerAction ? <div className="shrink-0">{headerAction}</div> : null}
      </div>
      {draft && savedPolicy ? (
        <form
          aria-label={`Run retention for ${factoryName}`}
          className="space-y-4"
          onSubmit={submit}
        >
          <p className="text-[13px] text-muted" id={hintId}>
            Enter a whole number from 1 to {retentionNumber.format(MAX_RUN_RETENTION_DAYS)}. Leave a
            field blank to keep that content indefinitely.
          </p>
          {review === "reloaded" ? (
            <p className="text-[13px] text-muted" role="status">
              Saved limits reloaded. Review your edits before saving.
            </p>
          ) : null}
          {needsReload ? (
            <div className="flex flex-wrap items-center gap-2">
              <InlineActionMessage
                className="flex-[1_1_16rem]"
                message={{
                  kind: "error",
                  text:
                    review === "changed"
                      ? "Retention limits changed. Reload the saved limits and review before saving."
                      : "Couldn’t confirm the save. Reload the saved limits and review before trying again.",
                }}
              />
              <Button
                className="ui-button-primary min-h-11 sm:min-h-9"
                disabled={busy}
                onClick={() => void reloadSavedLimits()}
                ref={reloadButtonRef}
                type="button"
              >
                <ActionButtonLabel
                  idle="Reload saved limits"
                  pending={busy}
                  pendingLabel="Reloading…"
                />
              </Button>
            </div>
          ) : null}
          <fieldset className="min-w-0" disabled={busy}>
            <legend className="sr-only">Retention limits for {factoryName}</legend>
            <div
              aria-hidden="true"
              className={`${limitColumns} hidden pb-1 type-label text-muted sm:grid`}
            >
              <span>Content</span>
              <span>{needsReload ? "Previously loaded" : "Saved limit"}</span>
              <span>Draft limit</span>
            </div>
            {retentionFields.map(({ key, label }) => (
              <div className={`grid ${limitColumns} border-t border-border py-2`} key={key}>
                <label
                  className="col-span-2 type-label text-foreground sm:col-span-1"
                  htmlFor={`${hintId}-input-${key}`}
                >
                  {label} retention (days)
                </label>
                <span className="type-secondary text-muted" id={`${hintId}-${key}`}>
                  <span aria-hidden="true">
                    <span className="sm:hidden">
                      {needsReload ? "Previously loaded: " : "Saved: "}
                    </span>
                    {formatLimit(savedPolicy[key])}
                  </span>
                  <span className="sr-only">
                    {`${needsReload ? "Previously loaded" : "Saved"}: ${formatLimit(savedPolicy[key])}`}
                  </span>
                </span>
                <input
                  aria-describedby={`${hintId} ${hintId}-${key}`}
                  autoComplete="off"
                  className="ui-input min-h-11 py-1.5 tabular-nums sm:min-h-9"
                  id={`${hintId}-input-${key}`}
                  inputMode="numeric"
                  max={MAX_RUN_RETENTION_DAYS}
                  min={1}
                  name={key}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setDraft((current) => current && { ...current, [key]: value });
                    setMessage(null);
                  }}
                  step={1}
                  type="number"
                  value={draft[key]}
                />
              </div>
            ))}
          </fieldset>
          {!needsReload ? (
            <Button
              className="ui-button-primary min-h-11 sm:min-h-9"
              disabled={busy}
              ref={saveButtonRef}
              type="submit"
            >
              <ActionButtonLabel idle="Save retention" pending={busy} pendingLabel="Saving…" />
            </Button>
          ) : null}
        </form>
      ) : message?.kind === "error" ? (
        <Button
          className="ui-button min-h-11 sm:min-h-9"
          onClick={() => {
            setMessage(null);
            setRevision((current) => current + 1);
          }}
          type="button"
        >
          Retry loading retention
        </Button>
      ) : (
        <p className="text-sm text-muted" role="status">
          Loading retention…
        </p>
      )}
      <InlineActionMessage message={policyToConfirm ? null : message} />
      {policyToConfirm && savedPolicy ? (
        <DestructiveConfirmationDialog
          actionLabel="Apply retention limits"
          cancelLabel="Keep saved limits"
          description={
            <>
              These limits also apply to existing content in {factoryName}. Wallie can permanently
              delete eligible content older than the new limits.
              {expiresExports
                ? " This also immediately expires the workspace’s running and completed exports. Existing download links will stop working."
                : null}
            </>
          }
          errorMessage={message?.kind === "error" ? message.text : null}
          onConfirm={() => void save(policyToConfirm, true)}
          onOpenChange={(open) => {
            if (!open) {
              setPolicyToConfirm(null);
              setMessage(null);
            }
          }}
          open
          pending={busy}
          pendingLabel="Applying…"
          restoreFocusRef={saveButtonRef}
          title={`Shorten retention limits for ${factoryName}?`}
        >
          <table className="w-full table-fixed border-collapse text-start text-sm tabular-nums [&_:is(th,td)]:border-b [&_:is(th,td)]:border-border [&_:is(th,td)]:py-2 [&_:is(th,td)]:pe-2 [&_:is(th,td)]:text-start [&_:is(th,td)]:align-top [&_:is(th,td)]:[overflow-wrap:anywhere]">
            <caption className="sr-only">Limits that will shorten</caption>
            <thead className="type-label text-muted">
              <tr>
                <th scope="col">Content</th>
                <th scope="col">Saved limit</th>
                <th scope="col">New limit</th>
              </tr>
            </thead>
            <tbody>
              {tightened.map(({ key, content }) => (
                <tr key={key}>
                  <th className="font-medium" scope="row">
                    {content}
                  </th>
                  <td className="text-muted">{formatLimit(savedPolicy[key])}</td>
                  <td className="font-semibold">{formatLimit(policyToConfirm[key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DestructiveConfirmationDialog>
      ) : null}
    </div>
  );
}
