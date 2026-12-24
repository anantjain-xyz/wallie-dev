"use client";

import { type RefObject, useId, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogFooter, useDialogDrawerDocked } from "@/components/ui/dialog";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { DictationButton } from "@/features/dictation/dictation-button";
import { insertDictatedText } from "@/features/dictation/text-insertion";
import type { ArtifactReviewThread, ReviewCursor } from "@/features/sessions/review/types";
import {
  isSessionSubmitShortcut,
  SESSION_SUBMIT_KEY_SHORTCUTS,
} from "@/features/sessions/session-submit-shortcut";

import type { FeedbackReviewSnapshot } from "./session-review-bar";

function threadQuote(thread: ArtifactReviewThread) {
  const anchor = thread.anchor;
  return anchor &&
    typeof anchor === "object" &&
    !Array.isArray(anchor) &&
    typeof anchor.quote === "string"
    ? anchor.quote
    : "Artifact text";
}

export type SessionFeedbackSheetProps = {
  artifactChanged: boolean;
  /** The reviewer is looking at another stage or an earlier version, with the review intact. */
  browsingAway?: "stage" | "version" | null;
  commentsChanged: boolean;
  /** The review moved and the list is being brought up to date without asking. */
  commentsUpdating?: boolean;
  displayedError: string | null;
  exactReviewClosed: boolean;
  exactReviewRevision?: number;
  feedbackDraft: string;
  feedbackMax: number;
  feedbackRef: RefObject<HTMLTextAreaElement | null>;
  feedbackTitleRef: RefObject<HTMLSpanElement | null>;
  feedbackVersion: string | null;
  onClose: () => void;
  onDraftChange: (value: string) => void;
  onLoadMore: (cursor: ReviewCursor | null) => void;
  onPreview: () => void;
  onReloadComments: () => void;
  onRestoreFocus: () => void;
  onSubmit: () => void;
  onToggleThread: (threadId: string, checked: boolean) => void;
  phaseActionBusy: boolean;
  phaseActionPending: "approve" | "reject" | null;
  previewLoading: boolean;
  /** Rendered feedback for the current draft and selection, when a preview is current. */
  previewText: string | null;
  rejectionArtifactId?: string;
  replaysUnconfirmed: boolean;
  reviewError: string | null;
  reviewLoading: boolean;
  reviewSnapshot: FeedbackReviewSnapshot | null;
  reviewUnavailable: boolean;
  selectedThreadIds: string[];
  selectionNotice: string | null;
  sessionId?: string;
  stageName: string;
  /** Platform label for the submit shortcut, when known on the client. */
  submitShortcutHint: string | null;
  threadMax: number;
};

/**
 * The Request changes form. From `md` up it is a drawer docked beside the artifact, so a
 * reviewer keeps reading, scrolling and commenting inline while the note takes shape. Below
 * `sm` it is a bottom sheet docked above the keyboard: the note grows with its content and
 * Preview and Queue rerun share one sticky footer row.
 * Loaded on first open by the review bar, which owns the draft and submission state.
 */
export function SessionFeedbackSheet({
  artifactChanged,
  browsingAway = null,
  commentsChanged,
  commentsUpdating = false,
  displayedError,
  exactReviewClosed,
  exactReviewRevision,
  feedbackDraft,
  feedbackMax,
  feedbackRef,
  feedbackTitleRef,
  feedbackVersion,
  onClose,
  onDraftChange,
  onLoadMore,
  onPreview,
  onReloadComments,
  onRestoreFocus,
  onSubmit,
  onToggleThread,
  phaseActionBusy,
  phaseActionPending,
  previewLoading,
  previewText,
  rejectionArtifactId,
  replaysUnconfirmed,
  reviewError,
  reviewLoading,
  reviewSnapshot,
  reviewUnavailable,
  selectedThreadIds,
  selectionNotice,
  sessionId,
  stageName,
  submitShortcutHint,
  threadMax,
}: SessionFeedbackSheetProps) {
  const feedbackFieldId = useId();
  const feedbackErrorId = useId();
  const feedbackCountId = useId();
  const [dictationBusy, setDictationBusy] = useState(false);

  function handleDictationTranscript(transcript: string) {
    const textarea = feedbackRef.current;
    const focused = Boolean(textarea && document.activeElement === textarea);
    const insertion = insertDictatedText({
      currentValue: textarea?.value ?? feedbackDraft,
      transcript,
      selectionStart: focused && textarea ? textarea.selectionStart : null,
      selectionEnd: focused && textarea ? textarea.selectionEnd : null,
    });
    onDraftChange(insertion.nextValue);
    requestAnimationFrame(() => {
      const target = feedbackRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(insertion.nextCaret, insertion.nextCaret);
    });
  }

  const docked = useDialogDrawerDocked();

  return (
    <DialogContent
      className="overscroll-contain"
      variant="drawer"
      description={`Queues another ${stageName} attempt with your feedback.`}
      dismissible={!phaseActionBusy}
      onKeyDown={(event) => {
        if (!isSessionSubmitShortcut(event)) return;
        event.preventDefault();
        if (dictationBusy) return;
        onSubmit();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        requestAnimationFrame(onRestoreFocus);
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        // Docked beside the artifact, the note is ready to type into. A modal sheet starts on
        // its title so a phone keyboard does not cover the form before it has been read.
        (docked ? feedbackRef : feedbackTitleRef).current?.focus({ preventScroll: true });
      }}
      title={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span ref={feedbackTitleRef} tabIndex={-1}>
            Request changes
          </span>
          {feedbackVersion ? (
            <span
              aria-hidden="true"
              className="rounded-content bg-control-muted px-1.5 py-0.5 text-xs font-medium [overflow-wrap:anywhere]"
            >
              {feedbackVersion}
            </span>
          ) : null}
        </span>
      }
    >
      {feedbackVersion ? <p className="sr-only">{feedbackVersion}</p> : null}
      {browsingAway ? (
        <p className="mb-4 text-sm text-muted" role="status">
          You’re viewing {browsingAway === "stage" ? "another stage" : "an earlier version"}. Go
          back to {feedbackVersion ?? "the artifact under review"} to send this feedback. Your draft
          is still here.
        </p>
      ) : artifactChanged || reviewUnavailable ? (
        <p className="mb-4 text-sm text-danger" role="alert">
          {artifactChanged
            ? `The artifact changed. Close this ${docked ? "panel" : "dialog"} and review the latest version. Your draft is still here.`
            : "This review is no longer available. Draft kept."}
        </p>
      ) : null}
      {selectionNotice ? (
        <p className="mb-3 text-xs text-muted" role="status">
          {selectionNotice}
        </p>
      ) : null}
      <label className="block text-xs font-semibold text-foreground" htmlFor={feedbackFieldId}>
        Feedback for Wallie
      </label>
      <textarea
        ref={feedbackRef}
        id={feedbackFieldId}
        autoComplete="off"
        name="feedback"
        value={feedbackDraft}
        aria-invalid={Boolean(displayedError)}
        aria-describedby={displayedError ? feedbackErrorId : feedbackCountId}
        onChange={(event) => onDraftChange(event.target.value)}
        className="ui-textarea mt-2 min-h-24 max-sm:max-h-[calc(var(--wallie-visual-viewport-height)-15rem)] max-sm:min-h-28 max-sm:text-base max-sm:[field-sizing:content] md:max-h-[50dvh] md:min-h-40 md:[field-sizing:content]"
        disabled={phaseActionBusy}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <DictationButton
          disabled={phaseActionBusy}
          onBusyChange={setDictationBusy}
          onTranscript={handleDictationTranscript}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p id={feedbackCountId} className="text-xs text-muted">
          {Array.from(feedbackDraft.trim()).length}/{feedbackMax}
          {sessionId ? " · Optional if you include a thread." : ""}
        </p>
        {displayedError ? (
          <p id={feedbackErrorId} className="text-xs text-danger" role="alert">
            {displayedError}
          </p>
        ) : null}
      </div>
      {sessionId ? (
        <fieldset
          className="mt-4 min-w-0 space-y-2 border-t border-border pt-2"
          disabled={phaseActionBusy || artifactChanged || reviewUnavailable}
        >
          <legend className="pr-2 text-xs font-semibold text-foreground">Inline comments</legend>
          {reviewLoading ? (
            <p className="text-xs text-muted" role="status">
              {reviewSnapshot ? "Checking for updates…" : "Loading inline comments…"}
            </p>
          ) : null}
          {commentsChanged && !commentsUpdating ? (
            <p className="text-xs text-danger" role="alert">
              {exactReviewRevision !== undefined
                ? "This review link is out of date. Open the current review to continue. Your note is still here."
                : "Review changed. Check the updated comments before sending. Note kept."}
            </p>
          ) : null}
          {reviewError ? (
            <p className="text-xs text-danger" role="alert">
              {reviewError}
            </p>
          ) : null}
          {reviewSnapshot?.threads.length === 0 ? (
            <p className="text-xs text-muted">
              No inline comments on this artifact yet.
              {docked ? " Select text in the artifact to add one." : ""}
            </p>
          ) : null}
          <div className="max-h-52 space-y-2 overflow-auto md:max-h-none md:overflow-visible">
            {reviewSnapshot?.threads.map((thread) => {
              const quote = threadQuote(thread);
              const sentRevision = reviewSnapshot.submittedThreadRevisions?.[thread.id];
              return (
                <label
                  key={thread.id}
                  className="flex min-h-11 cursor-pointer items-start gap-3 rounded-content border border-border p-3"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-accent"
                    checked={selectedThreadIds.includes(thread.id)}
                    disabled={
                      reviewLoading ||
                      commentsChanged ||
                      Boolean(reviewError) ||
                      thread.status !== "open"
                    }
                    aria-label={`Include thread: ${Array.from(quote).slice(0, 120).join("")}`}
                    onChange={(event) => onToggleThread(thread.id, event.target.checked)}
                  />
                  <span className="min-w-0 flex-1 text-xs">
                    <span className="block font-medium text-foreground">
                      {thread.kind === "blocking" ? "Blocking request" : "Discussion"} ·{" "}
                      {thread.status}
                    </span>
                    <span className="mt-1 line-clamp-2 block whitespace-pre-wrap break-words text-muted">
                      {quote}
                    </span>
                    <span className="mt-1 block text-muted">
                      Original version {thread.artifact_version} · {thread.author_label}
                      {thread.artifact_id !== rejectionArtifactId ? " · Carried forward" : ""}
                      {reviewSnapshot.mappings?.[thread.id]?.status === "outdated"
                        ? " · Outdated selection"
                        : ""}
                    </span>
                    <span className="mt-1 block text-muted">
                      {sentRevision === undefined
                        ? "Not submitted"
                        : sentRevision < thread.revision
                          ? "Unsent changes"
                          : "Submitted"}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {reviewSnapshot?.nextCursor ? (
              <Button
                type="button"
                className="ui-button min-h-11"
                disabled={reviewLoading || commentsChanged || Boolean(reviewError)}
                onClick={() => onLoadMore(reviewSnapshot.nextCursor)}
              >
                Load more threads
              </Button>
            ) : null}
            {reviewError || (commentsChanged && exactReviewRevision === undefined) ? (
              <Button
                type="button"
                className="ui-button min-h-11"
                disabled={reviewLoading}
                onClick={onReloadComments}
              >
                {reviewError ? "Reload comments" : "Review updated comments"}
              </Button>
            ) : null}
            {selectedThreadIds.length ? (
              <p className="text-xs text-muted" role="status">
                {selectedThreadIds.length} selected, including their current replies.
                {selectedThreadIds.length >= threadMax ? ` · Limit of ${threadMax} reached` : ""}
              </p>
            ) : null}
          </div>
        </fieldset>
      ) : null}
      <DialogFooter className="flex-wrap max-sm:flex-row max-sm:flex-nowrap">
        {sessionId ? (
          <Button
            type="button"
            className="ui-button max-sm:min-h-11 max-sm:flex-1 md:flex-1 md:whitespace-nowrap"
            disabled={
              phaseActionBusy ||
              exactReviewClosed ||
              previewLoading ||
              reviewLoading ||
              commentsChanged ||
              artifactChanged ||
              reviewUnavailable ||
              Boolean(reviewError) ||
              reviewSnapshot === null
            }
            onClick={onPreview}
          >
            {previewLoading ? "Loading preview…" : "Preview feedback"}
          </Button>
        ) : null}
        {/* The sheet and the docked drawer close from their own header control. */}
        <Button
          type="button"
          className="ui-button max-sm:hidden md:hidden"
          disabled={phaseActionBusy}
          onClick={onClose}
        >
          Close
        </Button>
        <Button
          type="button"
          aria-keyshortcuts={SESSION_SUBMIT_KEY_SHORTCUTS}
          className="ui-button-primary max-sm:min-h-11 max-sm:flex-1 md:flex-1 md:whitespace-nowrap"
          disabled={
            phaseActionBusy ||
            dictationBusy ||
            exactReviewClosed ||
            artifactChanged ||
            reviewUnavailable ||
            (Boolean(sessionId) &&
              (reviewLoading || commentsChanged || Boolean(reviewError) || reviewSnapshot === null))
          }
          onClick={onSubmit}
        >
          <ActionButtonLabel
            idle={replaysUnconfirmed ? "Retry same submission" : "Queue rerun"}
            pending={phaseActionPending === "reject"}
            pendingLabel="Queueing…"
          />
          {submitShortcutHint ? (
            <ShortcutHint className="ms-2" keys={[submitShortcutHint]} tone="on-primary" />
          ) : null}
        </Button>
      </DialogFooter>
      {previewText !== null ? (
        <section aria-label="Feedback preview" className="mt-3 min-w-0 border-t border-border pt-3">
          <p className="text-xs text-muted">
            If the review changes, reload comments before queueing the rerun.
          </p>
          <pre
            tabIndex={0}
            className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs [overflow-wrap:anywhere]"
          >
            {previewText}
          </pre>
        </section>
      ) : null}
    </DialogContent>
  );
}
