"use client";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import Image from "next/image";
import { useEffect, useRef, type ReactNode } from "react";

import { ArrowLeftIcon } from "@/components/shared/icons/arrow-left-icon";
import { ShimmerText } from "@/components/shared/shimmer-text";
import { PageHeader, PAGE_HEADER_TITLE_CLASS } from "@/components/ui/page-shell";
import { SessionsWorkbench } from "@/features/sessions/components/sessions-workbench";

export type SessionCreationPreview = {
  content: ReactNode;
  dismiss: () => void;
};

export type PendingSessionSnapshot = {
  factoryName?: string;
  images: { clientId: string; fileName: string; previewUrl: string }[];
  linearIssueUrl: string | null;
  prompt: string;
  repositoryName: string | null;
  routingOverride?: { label: string; reason: string };
  stages: { id: string; name: string }[];
  title: string;
};

export function PendingSessionCreation({
  onDismiss,
  replay = false,
  snapshot,
}: {
  onDismiss: () => void;
  replay?: boolean;
  snapshot: PendingSessionSnapshot;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => headingRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <SessionsWorkbench className="pt-6 sm:pt-8">
      <section
        className="ui-session-creation-enter"
        aria-label={replay ? "Retrying original request" : "Creating session"}
        data-session-creation
      >
        <PageHeader
          className="mb-4 sm:mb-4"
          eyebrowAsPlain
          eyebrow={
            <button
              className="inline-flex items-center gap-1.5 text-start cursor-pointer transition-colors hover:text-foreground"
              onClick={() => {
                onDismiss();
                requestAnimationFrame(() => {
                  const heading = document.getElementById("main-content")?.querySelector("h1");
                  if (heading && !heading.closest("[data-session-creation]")) {
                    heading.tabIndex = -1;
                    heading.focus();
                  }
                });
              }}
              type="button"
            >
              <ArrowLeftIcon />
              <span>Back to workspace</span>
            </button>
          }
          titleAsChild
          title={
            <h1
              className={`${PAGE_HEADER_TITLE_CLASS} outline-none`}
              ref={headingRef}
              tabIndex={-1}
            >
              {snapshot.title}
            </h1>
          }
          description={
            [snapshot.factoryName, snapshot.repositoryName].filter(Boolean).join(" · ") || null
          }
        />
        <div className="ui-sheet mb-3 space-y-1 px-4 py-3">
          <p className="type-body font-semibold text-foreground" role="status">
            <ShimmerText>{replay ? "Retrying original request…" : "Creating session…"}</ShimmerText>
          </p>
          <p className="type-secondary text-muted">Going back won’t cancel this request.</p>
        </div>
        <ol
          aria-label="Selected stages"
          className="ui-sheet mb-6 flex flex-wrap gap-x-6 gap-y-2 px-4 py-3"
        >
          {snapshot.stages.map((stage, index) => (
            <li key={stage.id} className="flex items-center gap-2 text-sm text-muted">
              <span className="type-annotation tabular-nums">{index + 1}</span>
              {stage.name}
            </li>
          ))}
        </ol>
        {snapshot.routingOverride ? (
          <section className="ui-sheet mb-6 max-w-[65ch] p-4">
            <h2 className="mb-2 text-sm font-semibold">Routing override</h2>
            <p className="break-words text-sm">{snapshot.routingOverride.label}</p>
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-muted">
              {snapshot.routingOverride.reason}
            </p>
          </section>
        ) : null}
        {snapshot.prompt ? (
          <section className="ui-sheet mb-6 max-w-[65ch] p-4">
            <h2 className="mb-2 text-sm font-semibold">Prompt</h2>
            <p className="whitespace-pre-wrap break-words text-sm leading-6">{snapshot.prompt}</p>
          </section>
        ) : null}
        {snapshot.images.length ? (
          <ul className="mb-6 flex flex-wrap gap-3" aria-label="Session images">
            {snapshot.images.map((image) => (
              <li key={image.clientId}>
                <Image
                  alt={image.fileName}
                  className="h-20 w-20 rounded-content border border-border object-cover"
                  height={80}
                  width={80}
                  src={image.previewUrl}
                  unoptimized
                />
              </li>
            ))}
          </ul>
        ) : null}
        {snapshot.linearIssueUrl ? (
          <a
            className="text-sm text-primary underline"
            href={snapshot.linearIssueUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open linked Linear issue
            <ArrowUpRightIcon className="-me-0.5 ms-0.5 inline-block size-3.5 align-[-0.2em]" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : null}
      </section>
    </SessionsWorkbench>
  );
}
