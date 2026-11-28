"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useTransition } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { BackLink } from "@/components/ui/back-link";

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
    <section className="mx-auto w-full max-w-xl px-6 py-16 sm:py-24" data-route-error>
      <p className="text-sm font-semibold text-accent">Wallie</p>
      <h1 ref={heading} tabIndex={canRetry ? -1 : undefined} className="mt-4 type-page-title">
        {title ?? (notFound ? "This page isn’t available" : "This page couldn’t load")}
      </h1>
      {detail ? <p className="mt-3 text-base leading-7 text-muted">{detail}</p> : null}
      <div className="mt-6 flex flex-wrap gap-3">
        {reset ? (
          <button
            className="ui-button-primary"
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
          </button>
        ) : null}
        <ReturnLink className="ui-button" href={returnHref}>
          {returnLabel}
        </ReturnLink>
        {actions}
      </div>
      <span role="status" className="sr-only">
        {pending ? "Trying again…" : ""}
      </span>
    </section>
  );
}
