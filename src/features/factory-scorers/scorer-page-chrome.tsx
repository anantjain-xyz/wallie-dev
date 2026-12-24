"use client";

import type { ReactNode } from "react";

import { GlassFill } from "@/components/ui/glass";
import { PinnedStatus, type PinnedStatusItem } from "@/components/ui/page-sections";
import { OnThisPage, PinnedBar } from "@/components/ui/page-sections-client";
import { Status } from "@/components/ui/status";
import { pinRevisionLabel } from "@/lib/factory-definitions/release-labels";
import { cn } from "@/lib/utils";

import { ScorerDraftLink, useScorerDraftGuard } from "./scorer-draft-guard";

const valueLink = "text-accent underline underline-offset-2";

/**
 * The scorer page's pinned bar: what is in the release, the latest saved revision,
 * and whether the rubric has unsaved edits, with the one next step on the right.
 */
export function ScorerPinnedBar({
  canEdit,
  inRelease,
  latest,
  paused,
  pinHref,
  releaseHref,
  releaseUnavailable = false,
  saved,
}: {
  canEdit: boolean;
  inRelease: { revisionNumber: number } | null;
  latest: { revisionNumber: number; inRelease: boolean };
  paused: boolean;
  /** Runtime & Releases with the latest revision added; only for members who can pin. */
  pinHref?: string;
  releaseHref: string;
  /** The release could not be read: say so instead of guessing what it pins. */
  releaseUnavailable?: boolean;
  /** Shown once after a save, in the bar's second row. */
  saved?: ReactNode;
}) {
  const edited = useScorerDraftGuard()?.edited ?? false;
  const items: PinnedStatusItem[] = [
    {
      label: "In release",
      value: releaseUnavailable ? (
        "Unavailable"
      ) : inRelease ? (
        <ScorerDraftLink className={valueLink} href={releaseHref}>
          Revision {inRelease.revisionNumber}
        </ScorerDraftLink>
      ) : (
        "None, nothing is scored yet"
      ),
      tone: inRelease && !releaseUnavailable ? "default" : "muted",
    },
    {
      label: "Latest revision",
      value: (
        <>
          <a className={valueLink} href="#revision-history">
            Revision {latest.revisionNumber}
          </a>
          {latest.inRelease || releaseUnavailable ? null : (
            <span className="font-normal text-muted">· not in release</span>
          )}
        </>
      ),
    },
    {
      label: "Rubric edits",
      value: !canEdit ? (
        "Read only"
      ) : (
        <span role="status">
          {edited ? (
            <a className="underline underline-offset-2" href="#draft-rubric">
              Unsaved edits
            </a>
          ) : (
            "No unsaved edits"
          )}
        </span>
      ),
      tone: canEdit && edited ? "warning" : "muted",
    },
  ];
  const actions =
    paused || pinHref ? (
      <>
        {paused ? <Status compact label="Paused" value="blocked" /> : null}
        {pinHref ? (
          <ScorerDraftLink
            className={cn("ui-button", !edited && "ui-button-primary")}
            href={pinHref}
          >
            <GlassFill />
            {pinRevisionLabel(latest.revisionNumber, "page")}
          </ScorerDraftLink>
        ) : null}
      </>
    ) : undefined;
  return (
    <PinnedBar>
      <PinnedStatus
        actions={actions}
        actionsLabel="Scorer actions"
        id="scorer-status"
        items={items}
      >
        {releaseUnavailable || saved ? (
          <div className="space-y-1">
            {releaseUnavailable ? (
              // Not `BlockedNote`: its link would leave the page without asking about unsaved edits.
              <p className="type-secondary max-w-[65ch] text-muted">
                Couldn’t read the release, so release status is not shown.{" "}
                <ScorerDraftLink className={valueLink} href={releaseHref}>
                  Open Runtime & Releases
                </ScorerDraftLink>
              </p>
            ) : null}
            {saved}
          </div>
        ) : null}
      </PinnedStatus>
    </PinnedBar>
  );
}

/** "On this page" for the scorer page, with an "Edited" badge on Rubric while edits are unsaved. */
export function ScorerOnThisPage() {
  const edited = useScorerDraftGuard()?.edited ?? false;
  return (
    <OnThisPage
      groups={[
        {
          label: "Monitor",
          items: [
            { id: "scorer-trends", label: "Scorer trends" },
            { id: "scorer-health", label: "Scorer health" },
          ],
        },
        {
          label: "Change",
          items: [
            {
              id: "draft-rubric",
              label: "Rubric",
              badge: edited ? { tone: "edited", text: "Edited" } : undefined,
            },
            { id: "scorer-calibration", label: "Calibration sets" },
          ],
        },
        { label: "More", items: [{ id: "revision-history", label: "Revision history" }] },
      ]}
    />
  );
}
