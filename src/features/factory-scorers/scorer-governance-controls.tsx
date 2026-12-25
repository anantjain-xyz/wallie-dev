"use client";

import Link from "next/link";
import { useId, useRef, useState, type FormEvent } from "react";
import type { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  CALIBRATION_NAME_MAX_CODE_POINTS,
  calibrationCandidatePageSchema,
  type CalibrationCandidatePage,
  type CalibrationRevision,
  type ScorerGovernanceCommand,
  type ScorerPause,
  scorerGovernanceCommandSchema,
  scorerGovernanceResponseSchema,
} from "@/lib/factory-evaluations/scorer-governance-contracts";

import {
  calibrationCaseHref,
  calibrationCaseName,
  calibrationCaseVerdict,
} from "./scorer-calibration-case";
import { scoreReasonDetail } from "./score-outcome";
import { useGovernanceAction } from "./use-governance-action";

export function GovernanceFeedback({
  action,
}: {
  action: {
    message: FlashMessage | null;
    conflict: boolean;
    busy: boolean;
    reload: () => void;
  };
}) {
  return (
    <>
      <InlineActionMessage message={action.message} />
      {action.conflict ? (
        <Button className="ui-button" disabled={action.busy} onClick={action.reload} type="button">
          Reload controls
        </Button>
      ) : null}
    </>
  );
}

type ScorerResponse = z.output<typeof scorerGovernanceResponseSchema>;

export function ScorerPauseControl({
  endpoint,
  pause: serverPause,
}: {
  endpoint: string;
  pause: ScorerPause;
}) {
  const action = useGovernanceAction<ScorerGovernanceCommand, ScorerResponse, ScorerPause>({
    endpoint,
    response: scorerGovernanceResponseSchema,
    successText: "Scorer admission updated.",
    current: serverPause,
    savedCurrent: (result) => (result.action === "pause" ? result.pause : undefined),
  });
  const pause = action.current;
  // A saved pause has a new revision, which ends the confirmation for this one.
  const [confirmingRevision, setConfirmingRevision] = useState<number | null>(null);
  const confirming = !pause.paused && confirmingRevision === pause.revision;
  const control = useRef<HTMLButtonElement>(null);
  const toggle = () =>
    void action.run({ action: "pause", expectedRevision: pause.revision, paused: !pause.paused });
  return (
    <div className="space-y-3">
      {pause.paused ? (
        <Button
          className="ui-button"
          disabled={action.busy || action.conflict}
          onClick={toggle}
          ref={control}
          type="button"
        >
          <ActionButtonLabel
            idle="Resume sampled evaluations"
            pending={action.busy}
            pendingLabel="Saving…"
          />
        </Button>
      ) : (
        <DestructiveConfirmationDialog
          actionDisabled={action.conflict}
          actionLabel="Pause evaluations"
          cancelLabel="Keep evaluating"
          description="In this factory, new sampled evaluations for this scorer will be skipped, and queued work and retries will wait. Active attempts can finish. Production runs continue."
          errorMessage={action.message?.kind === "error" ? action.message.text : null}
          onConfirm={toggle}
          onOpenChange={(open) => {
            if (open) action.setMessage(null);
            setConfirmingRevision(open ? pause.revision : null);
          }}
          open={confirming}
          pending={action.busy}
          pendingLabel="Saving…"
          restoreFocusRef={control}
          title="Pause this scorer across all rubric revisions?"
          trigger={
            <Button
              className="ui-button"
              disabled={action.busy || action.conflict}
              ref={control}
              type="button"
            >
              Pause sampled evaluations
            </Button>
          }
        />
      )}
      {confirming ? null : <GovernanceFeedback action={action} />}
    </div>
  );
}

export function CalibrationForm({
  endpoint,
  current: serverCurrent,
  candidatePage,
  scorerRevisionId,
  workspaceSlug,
}: {
  endpoint: string;
  current?: CalibrationRevision;
  candidatePage: CalibrationCandidatePage;
  scorerRevisionId: string;
  workspaceSlug: string;
}) {
  const newSet = useRef<string | null>(null);
  const descriptionId = useId();
  const [calibrationName, setCalibrationName] = useState(serverCurrent?.name ?? "");
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [older, setOlder] = useState<CalibrationCandidatePage | null>(null);
  const [pageMessage, setPageMessage] = useState<FlashMessage | null>(null);
  const nameLength = Array.from(calibrationName.trim()).length;
  const nameTooLong = nameLength > CALIBRATION_NAME_MAX_CODE_POINTS;
  const latestIds = new Set(candidatePage.candidates.map(({ id }) => id));
  const candidates = [
    ...candidatePage.candidates,
    ...(older?.candidates.filter(({ id }) => !latestIds.has(id)) ?? []),
  ];
  const next = older ?? candidatePage;
  const pages = useApiAction<unknown, [string, string]>({
    call(beforeCandidateAt, beforeCandidateId) {
      return fetch(`${endpoint}?${new URLSearchParams({ beforeCandidateAt, beforeCandidateId })}`, {
        cache: "no-store",
      });
    },
    onSuccess(payload, [previousAt, previousId]) {
      const page = calibrationCandidatePageSchema.parse(payload);
      if (
        page.next_before_candidate_at === previousAt &&
        page.next_before_candidate_id === previousId
      ) {
        throw new Error("Could not advance calibration cases.");
      }
      setPageMessage(null);
      setOlder((previous) => ({
        ...page,
        candidates: [
          ...new Map(
            [...(previous?.candidates ?? []), ...page.candidates].map((candidate) => [
              candidate.id,
              candidate,
            ]),
          ).values(),
        ],
      }));
    },
    errorText: "Could not load older calibration cases.",
    setFlashMessage: setPageMessage,
  });
  const action = useGovernanceAction<
    ScorerGovernanceCommand,
    ScorerResponse,
    CalibrationRevision | undefined
  >({
    endpoint,
    response: scorerGovernanceResponseSchema,
    successText: "Calibration version published.",
    current: serverCurrent,
    savedCurrent: (result) => (result.action === "calibration" ? result.calibration : undefined),
  });
  const current = action.current;
  const selected = new Set(current?.adjudication_ids);
  const savedRefs = new Map(
    current?.case_refs.map((reference) => [reference.adjudication_id, reference]),
  );
  const candidateById = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const orderedIds = [...new Set([...(current?.adjudication_ids ?? []), ...candidateById.keys()])];
  const isChecked = (id: string) => choices[id] ?? selected.has(id);
  const select = (id: string, checked: boolean) =>
    setChoices((previous) => ({ ...previous, [id]: checked }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const setId = current?.set_id ?? (newSet.current ??= crypto.randomUUID());
    const command = scorerGovernanceCommandSchema.safeParse({
      action: "calibration",
      setId,
      expectedRevision: current?.revision ?? 0,
      scorerRevisionId: current?.scorer_revision_id ?? scorerRevisionId,
      name: calibrationName,
      adjudicationIds: orderedIds.filter(isChecked),
    });
    if (!command.success) {
      action.setMessage({
        kind: "error",
        text: "Enter a calibration set name and select 1–40 adjudicated cases.",
      });
      return;
    }
    void action.run(command.data).then((result) => {
      // The form now drafts the next version of the saved set. Name and case
      // edits made while publishing are kept: the saved set already holds the
      // submitted ones.
      if (result?.action === "calibration") newSet.current = null;
    });
  }

  const visibleCases = orderedIds.flatMap((id, index) => {
    const candidate = candidateById.get(id);
    const saved = savedRefs.get(id);
    const namedCase = candidate?.session_title ? candidate : saved;
    const judgedCase = candidate ?? saved;
    const fallback = selected.has(id)
      ? `Saved case ${index + 1} · Details unavailable`
      : "Evaluation · Session unavailable";
    const name = namedCase ? calibrationCaseName(namedCase, fallback) : fallback;
    const verdict = judgedCase ? calibrationCaseVerdict(judgedCase) : "";
    const reason = candidate ? scoreReasonDetail(candidate.reason) : null;
    if (!`${name} ${verdict}`.toLowerCase().includes(search.trim().toLowerCase())) return [];
    const runId = candidate?.run_id ?? saved?.run_id;
    const attemptId = candidate?.attempt_id ?? saved?.attempt_id;
    return [
      {
        id,
        name,
        verdict,
        reason,
        note: candidate ? (candidate.note ?? "Adjudication note withheld") : null,
        href: runId && attemptId ? calibrationCaseHref(workspaceSlug, id, runId, attemptId) : null,
      },
    ];
  });

  return (
    <form className="space-y-4" onSubmit={submit}>
      <div className="space-y-1.5">
        <label className="type-label flex min-w-0 flex-col gap-1.5">
          Calibration set name
          <input
            aria-describedby={`${descriptionId}-name`}
            aria-invalid={nameTooLong || undefined}
            className="ui-input"
            name="name"
            onChange={(event) => setCalibrationName(event.currentTarget.value)}
            required
            value={calibrationName}
          />
        </label>
        <p
          className={`type-annotation ${nameTooLong ? "text-danger" : "text-muted"}`}
          id={`${descriptionId}-name`}
        >
          {nameLength} / {CALIBRATION_NAME_MAX_CODE_POINTS} characters.
          {nameTooLong ? " Shorten the name to publish." : ""}
        </p>
      </div>
      <fieldset className="min-w-0 space-y-3">
        <legend className="type-label">Calibration cases</legend>
        {orderedIds.length ? (
          <>
            <label className="type-label block max-w-md space-y-1.5">
              <span>Filter saved and loaded cases</span>
              <input
                className="ui-input"
                type="search"
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </label>
            <p className="type-annotation text-muted" role="status">
              {orderedIds.filter(isChecked).length} selected
              {search.trim() ? ` · ${visibleCases.length} matching loaded or saved cases` : ""}
            </p>
            {visibleCases.length ? (
              <ul className="max-h-72 divide-y divide-border overflow-auto rounded-content border border-border">
                {visibleCases.map(({ id, name, verdict, reason, note, href }) => (
                  <li className="min-w-0 space-y-1 px-3 py-2.5" key={id}>
                    <label className="flex items-start gap-3">
                      <input
                        className="mt-0.5 accent-accent"
                        aria-label={name}
                        aria-describedby={verdict || note ? `${descriptionId}-${id}` : undefined}
                        checked={isChecked(id)}
                        onChange={(event) => select(id, event.currentTarget.checked)}
                        type="checkbox"
                      />
                      <span className="min-w-0 break-words">
                        <span className="type-label block text-foreground">{name}</span>
                        <span
                          id={verdict || note ? `${descriptionId}-${id}` : undefined}
                          className="type-secondary block text-muted"
                        >
                          {verdict ? (
                            <span className="block">
                              {verdict}
                              {reason ? ` · ${reason}` : ""}
                            </span>
                          ) : null}
                          {note ? <span className="block">{note}</span> : null}
                        </span>
                      </span>
                    </label>
                    {href ? (
                      <Link
                        className="type-secondary ml-6 text-accent underline underline-offset-4"
                        href={href}
                        aria-label={`Inspect adjudication: ${name}`}
                        prefetch={false}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Inspect adjudication (new tab)
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="type-secondary text-muted">
                {next.next_before_candidate_at && next.next_before_candidate_id
                  ? "No loaded cases match. Change the filter or load older cases."
                  : "No cases match. Change the filter."}
              </p>
            )}
          </>
        ) : (
          <p className="type-secondary text-muted">
            Adjudicate an evaluation before creating calibration cases.
          </p>
        )}
        {next.next_before_candidate_at && next.next_before_candidate_id ? (
          <Button
            className="ui-button"
            disabled={pages.isBusy}
            type="button"
            onClick={() => {
              if (next.next_before_candidate_at && next.next_before_candidate_id) {
                void pages.run(next.next_before_candidate_at, next.next_before_candidate_id);
              }
            }}
          >
            <ActionButtonLabel
              idle="Load older calibration cases"
              pending={pages.isBusy}
              pendingLabel="Loading cases"
            />
          </Button>
        ) : null}
        <InlineActionMessage message={pageMessage} />
      </fieldset>
      <Button
        className="ui-button"
        disabled={action.busy || action.conflict || nameTooLong || !orderedIds.length}
        type="submit"
      >
        <ActionButtonLabel
          idle={current ? "Publish next version" : "Publish calibration set"}
          pending={action.busy}
          pendingLabel="Publishing"
        />
      </Button>
      <GovernanceFeedback action={action} />
    </form>
  );
}
