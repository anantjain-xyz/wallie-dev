"use client";

import { useEffect, useState } from "react";

import { GitHubIcon } from "@/components/shared/icons/github-icon";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { ReviewUnifiedDiff } from "./review-unified-diff";
import { usePrDiff } from "./use-pr-diff";

export function shortSha(value: string | null) {
  return value ? value.slice(0, 7) : "unknown";
}

type SessionReviewDiffProps = {
  historical?: boolean;
  observedHeadSha: string | null;
  observedBaseSha: string | null;
  prUrl: string | null;
  sessionId: string;
};

/** Lazily loads the bounded canonical GitHub diff only when a reviewer asks for it. */
export function SessionReviewDiff(props: SessionReviewDiffProps) {
  const [open, setOpen] = useState(false);
  const revisionKey = [
    props.sessionId,
    props.prUrl,
    props.observedHeadSha?.toLowerCase(),
    props.observedBaseSha?.toLowerCase(),
  ].join(":");

  return (
    <SessionReviewDiffRevision
      key={revisionKey}
      {...props}
      open={open}
      onToggle={() => setOpen((current) => !current)}
    />
  );
}

/** Reset cached data on an observed revision change without collapsing the diff. */
function SessionReviewDiffRevision({
  historical,
  observedHeadSha,
  observedBaseSha,
  prUrl,
  sessionId,
  open,
  onToggle,
}: SessionReviewDiffProps & {
  open: boolean;
  onToggle: () => void;
}) {
  const { value, error, loading, refresh } = usePrDiff(sessionId);
  const fullDiffUrl = prUrl ? `${prUrl}/files` : null;
  const revisionMismatch = Boolean(
    value &&
    ((observedHeadSha && value.headSha.toLowerCase() !== observedHeadSha.toLowerCase()) ||
      (observedBaseSha && value.baseSha.toLowerCase() !== observedBaseSha.toLowerCase())),
  );

  useEffect(() => {
    if (!open || value || loading || error) return;
    void refresh();
  }, [error, loading, open, refresh, value]);

  if (!prUrl) return null;

  return (
    <section aria-labelledby="review-evidence-diff-heading" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <h3 id="review-evidence-diff-heading" className="text-sm font-semibold text-foreground">
            Code changes
          </h3>
          {historical ? (
            <span className="text-xs text-warning">
              Changes for the current pull request, not this artifact version.
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {open ? (
            <button
              type="button"
              className="min-h-11 rounded-full px-3 text-xs font-medium text-muted hover:bg-control-muted hover:text-foreground"
              disabled={loading}
              onClick={() => void refresh()}
            >
              {loading ? "Reloading…" : "Reload"}
            </button>
          ) : null}
          <button
            type="button"
            aria-controls="review-evidence-diff-region"
            aria-expanded={open}
            className="min-h-11 rounded-full px-3 text-xs font-medium text-accent hover:bg-control-muted"
            onClick={onToggle}
          >
            {open ? "Hide code changes" : "Show code changes"}
          </button>
        </div>
      </div>
      {open ? (
        <div id="review-evidence-diff-region" className="mt-3 min-w-0">
          {loading && !value ? (
            <p className="text-xs text-muted" role="status">
              Loading code changes from GitHub…
            </p>
          ) : null}
          {error ? (
            <div
              className="rounded-content border border-danger/20 bg-danger-soft p-3"
              role="alert"
            >
              <p className="text-xs text-danger">{error}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" className="ui-button min-h-11" onClick={() => void refresh()}>
                  Retry
                </Button>
                {fullDiffUrl ? (
                  <ButtonAnchor
                    className="ui-button min-h-11"
                    href={fullDiffUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Open full diff on GitHub
                    <span className="sr-only"> (opens in a new tab)</span>
                  </ButtonAnchor>
                ) : null}
              </div>
            </div>
          ) : null}
          {value ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <span>
                  {value.files.length} changed file{value.files.length === 1 ? "" : "s"}
                </span>
                <span className="text-success">+{value.additions.toLocaleString()}</span>
                <span className="text-danger">−{value.deletions.toLocaleString()}</span>
                <span>
                  Head <code className="font-mono">{shortSha(value.headSha)}</code>
                </span>
                <span>
                  Base <code className="font-mono">{shortSha(value.baseSha)}</code>
                </span>
                {value.state === "merged" ? <span>Merged on GitHub</span> : null}
                {value.state === "closed" ? <span>Closed on GitHub</span> : null}
                {value.draft ? <span>Draft</span> : null}
              </div>
              {revisionMismatch ? (
                <div className="mt-2 rounded-content border border-warning/20 bg-warning-soft px-3 py-2 text-xs text-warning">
                  <p role="status">
                    This diff and delivery verification cover different revisions. Refresh
                    verification before approving. Reload code changes to inspect the current
                    revision.
                  </p>
                  <details className="mt-2">
                    <summary className="cursor-pointer">Revision details</summary>
                    <dl className="mt-2 grid grid-cols-2 gap-2">
                      <div>
                        <dt>Diff head</dt>
                        <dd>
                          <code>{shortSha(value.headSha)}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Diff base</dt>
                        <dd>
                          <code>{shortSha(value.baseSha)}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Verified head</dt>
                        <dd>
                          <code>{shortSha(observedHeadSha)}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Verified base</dt>
                        <dd>
                          <code>{shortSha(observedBaseSha)}</code>
                        </dd>
                      </div>
                    </dl>
                  </details>
                </div>
              ) : null}
              {value.truncated ? (
                <p className="mt-2 text-xs text-muted">
                  Only part of the diff is shown. Open the full diff on GitHub.
                </p>
              ) : null}
              {value.files.length === 0 ? (
                <p className="mt-3 text-xs text-muted">
                  GitHub returned no changed files for this pull request.
                </p>
              ) : (
                <ul className="mt-3 space-y-4">
                  {value.files.map((file) => (
                    <li
                      key={`${file.status}:${file.filename}`}
                      className="min-w-0 border-t border-border pt-4 first:border-t-0 first:pt-0"
                    >
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-foreground">
                            <span className="mr-2 uppercase tracking-wide text-muted">
                              {file.status}
                            </span>
                            <code className="break-all font-mono">{file.filename}</code>
                          </p>
                          {file.previousFilename ? (
                            <p className="mt-1 text-xs text-muted">
                              Renamed from{" "}
                              <code className="break-all font-mono">{file.previousFilename}</code>
                            </p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-2 text-xs text-muted">
                          <span className="text-success">+{file.additions.toLocaleString()}</span>
                          <span className="text-danger">−{file.deletions.toLocaleString()}</span>
                          {file.blobUrl ? (
                            <a
                              className="text-accent underline"
                              href={file.blobUrl}
                              rel="noreferrer"
                              target="_blank"
                            >
                              Open file on GitHub
                              <span className="sr-only"> (opens in a new tab)</span>
                            </a>
                          ) : null}
                        </div>
                      </div>
                      {file.patch ? (
                        <ReviewUnifiedDiff
                          patch={file.patch}
                          label={`Unified diff for ${file.filename}`}
                        />
                      ) : null}
                      {file.patchUnavailable ? (
                        <p className="mt-2 text-xs text-muted">
                          GitHub didn’t provide a text diff for this file.
                        </p>
                      ) : null}
                      {file.patchTruncated ? (
                        <p className="mt-2 text-xs text-warning">
                          This file&apos;s diff is truncated at the review limit. Open the full diff
                          on GitHub.
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {value.hasMore ? (
                <p className="mt-3 text-xs text-muted">
                  Only the first {value.limits.maxFiles} changed files are shown. Open the full diff
                  on GitHub for the rest.
                </p>
              ) : null}
              {fullDiffUrl ? (
                <ButtonAnchor
                  className="ui-button mt-3 min-h-11"
                  href={fullDiffUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  <GitHubIcon className="size-4" />
                  Open full diff on GitHub
                  <span className="sr-only"> (opens in a new tab)</span>
                </ButtonAnchor>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
