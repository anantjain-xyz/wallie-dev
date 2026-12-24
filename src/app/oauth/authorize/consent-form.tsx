"use client";

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";

const selectionMessage = "Select at least one factory to allow access.";

export function ConsentForm({
  authorizationId,
  children,
  technicalDetails,
}: {
  authorizationId: string;
  children: ReactNode;
  technicalDetails?: { issuer: string; resource: string };
}) {
  const pendingRef = useRef(false);
  const firstError = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);
  const [selectionError, setSelectionError] = useState(false);

  useEffect(() => {
    function resetPending(event: PageTransitionEvent) {
      if (!event.persisted) return;
      pendingRef.current = false;
      setPending(null);
    }
    window.addEventListener("pageshow", resetPending);
    return () => window.removeEventListener("pageshow", resetPending);
  }, []);

  useEffect(() => {
    if (selectionError) firstError.current?.focus();
  }, [selectionError]);

  function submit(event: FormEvent<HTMLFormElement>) {
    if (pendingRef.current) {
      event.preventDefault();
      return;
    }
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (!(submitter instanceof HTMLButtonElement)) return;
    if (submitter.value === "allow" && !new FormData(event.currentTarget).has("factoryIds")) {
      event.preventDefault();
      if (selectionError) firstError.current?.focus();
      setSelectionError(true);
      return;
    }
    pendingRef.current = true;
    setSelectionError(false);
    setPending(submitter.value === "allow" ? "allow" : "deny");
  }

  return (
    <form
      action="/oauth/authorize/decision"
      method="post"
      className="min-w-0 space-y-5"
      onSubmit={submit}
      onChange={() => setSelectionError(false)}
    >
      <input name="authorizationId" type="hidden" value={authorizationId} />
      {selectionError && (
        <p
          className="type-secondary border-s-2 border-danger ps-2 text-danger focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
          ref={firstError}
          role="alert"
          tabIndex={-1}
        >
          {selectionMessage}
        </p>
      )}
      {children}
      <div className="flex flex-wrap gap-2 max-sm:[&>button]:flex-1">
        <Button
          aria-disabled={!!pending}
          className="ui-button min-h-11"
          name="decision"
          type="submit"
          value="deny"
        >
          <ActionButtonLabel
            idle="Deny access"
            pending={pending === "deny"}
            pendingLabel="Denying access…"
          />
        </Button>
        <Button
          aria-disabled={!!pending}
          className="ui-button-primary min-h-11"
          name="decision"
          type="submit"
          value="allow"
        >
          <ActionButtonLabel
            idle="Allow access"
            pending={pending === "allow"}
            pendingLabel="Allowing access…"
          />
        </Button>
        <span className="sr-only" role="status">
          {pending === "allow" ? "Allowing access…" : pending === "deny" ? "Denying access…" : ""}
        </span>
      </div>
      {technicalDetails && (
        <MetadataList className="border-t border-border pt-3" variant="compact">
          <MetadataItem
            label="Issuer"
            copyLabel="Issuer URL"
            copyValue={technicalDetails.issuer}
            monospace={false}
            truncate="none"
          />
          <MetadataItem
            label="Resource"
            copyLabel="Resource URL"
            copyValue={technicalDetails.resource}
            monospace={false}
            truncate="none"
          />
        </MetadataList>
      )}
    </form>
  );
}
