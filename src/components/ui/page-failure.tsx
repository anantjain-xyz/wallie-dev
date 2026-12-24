"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useTransition } from "react";

import { Wallie } from "@/components/shared/wallie";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { BackLink } from "@/components/ui/back-link";
import { Button } from "@/components/ui/button";
import { GlassFill } from "@/components/ui/glass";

export function PageFailure({
  actions,
  description,
  notFound = false,
  reset,
  returnHref = "/",
  returnIsBack = true,
  returnLabel = "Back to Wallie",
  title,
}: {
  actions?: ReactNode;
  description?: string;
  notFound?: boolean;
  reset?: () => void;
  returnHref?: string;
  returnIsBack?: boolean;
  returnLabel?: string;
  title?: string;
}) {
  const [pending, startRetry] = useTransition();
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const canRetry = Boolean(reset);
  const ReturnLink = returnIsBack ? BackLink : Link;
  const detail =
    description ??
    (notFound
      ? "Check your account or ask the person who shared the link to check your access."
      : null);
  useEffect(() => {
    if (canRetry) heading.current?.focus();
  }, [canRetry]);

  return (
    <section
      className="mx-auto w-full max-w-xl px-4 py-8 sm:px-0 sm:py-20"
      data-route-error
      data-page-failure=""
    >
      <div className="ui-sheet p-5 sm:p-7" data-page-failure-panel="">
        <Wallie
          mood={notFound ? "thinking" : "concerned"}
          className="mb-4 h-16 w-[70px] text-accent"
        />
        <p className="type-secondary mb-2 font-medium text-muted" data-page-failure-brand="">
          Wallie
        </p>
        <h1
          ref={heading}
          tabIndex={canRetry ? -1 : undefined}
          className="type-page-title w-fit max-w-full wrap-anywhere focus-visible:rounded-content focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
        >
          {title ?? (notFound ? "This page isn’t available" : "This page couldn’t load")}
        </h1>
        {detail ? (
          <p className="mt-3 max-w-[58ch] text-base leading-7 text-muted">{detail}</p>
        ) : null}
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-4">
          {reset ? (
            <Button
              className="ui-button-primary min-h-11"
              disabled={pending}
              onClick={() =>
                startRetry(() => {
                  router.refresh();
                  reset();
                })
              }
              type="button"
            >
              <ActionButtonLabel idle="Try again" pending={pending} pendingLabel="Trying again…" />
            </Button>
          ) : null}
          <ReturnLink
            className={canRetry ? "ui-link-action" : "ui-button-primary min-h-11"}
            href={returnHref}
          >
            {/* BackLink brings its own glass. */}
            {canRetry || returnIsBack ? null : <GlassFill />}
            {returnLabel}
          </ReturnLink>
          {actions}
        </div>
        <span role="status" className="sr-only">
          {pending ? "Trying again…" : ""}
        </span>
      </div>
    </section>
  );
}
