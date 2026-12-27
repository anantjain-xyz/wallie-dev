"use client";

import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { ignorePasswordManagers } from "@/components/ui/password-manager";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import {
  loginPath,
  onboardingWorkspacePath,
  workspaceBasePath,
  workspaceOnboardingPath,
} from "@/lib/routes";
import { addressSlugPattern } from "@/lib/slugs";
import { createWorkspaceInputSchema, slugifyWorkspaceName } from "@/lib/workspaces";

const workspaceAddressFormat =
  "Use lowercase letters or numbers, with single hyphens between words.";
const workspaceFieldCopy = {
  name: { invalid: "Enter a workspace name.", tooLong: "Use 80 characters or fewer for the name." },
  slug: { invalid: workspaceAddressFormat, tooLong: "Use 63 characters or fewer for the address." },
};
const addressTakenCopy = "That address was just taken. Try again or choose another address.";
const slugPreviewReceipt = z.object({
  requested: z.string(),
  resolved: z.string().regex(addressSlugPattern),
});
const SLUG_PREVIEW_DELAY_MS = 300;

type SlugPreviewRequest = (slug: string, signal: AbortSignal) => Promise<Response>;

const requestSlugPreview: SlugPreviewRequest = (slug, signal) =>
  fetch(`/api/workspaces/slug-preview?slug=${encodeURIComponent(slug)}`, { signal });

function isWorkspaceSlug(value: string) {
  return value.length <= 63 && addressSlugPattern.test(value);
}

const creationReceipt = z.object({
  redirectTo: z.string(),
  workspace: z.object({ slug: z.string().regex(addressSlugPattern) }),
});

/**
 * `appHost` is the host the address is shown under, e.g. `wallie.dev`.
 * `previewSlug` replaces the address preview request in fixtures; pass a stable
 * function, because a new one starts a new preview.
 */
export function WorkspaceOnboardingForm({
  appHost,
  previewSlug = requestSlugPreview,
}: {
  appHost: string;
  previewSlug?: SlugPreviewRequest;
}) {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const [submissionError, setSubmissionError] = useState<
    "rejected" | "taken" | "unconfirmed" | null
  >(null);
  const [fieldError, setFieldError] = useState<{ field: "name" | "slug"; message: string } | null>(
    null,
  );
  const [name, setName] = useState("");
  // null while the address follows the name; the typed address once edited.
  const [customSlug, setCustomSlug] = useState<string | null>(null);
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [slugPreview, setSlugPreview] = useState<z.infer<typeof slugPreviewReceipt> | null>(null);
  const [previewRequestCount, setPreviewRequestCount] = useState(0);
  const inFlightRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const derivedSlug = slugifyWorkspaceName(name);
  const requestedSlug = customSlug === null ? derivedSlug : customSlug.trim();
  const canPreview = isWorkspaceSlug(requestedSlug) && (customSlug !== null || name.trim() !== "");
  // A preview for an earlier address is stale; show the local address until the
  // current one resolves, and keep it if the preview fails.
  const resolvedSlug =
    canPreview && slugPreview?.requested === requestedSlug ? slugPreview.resolved : requestedSlug;
  const addressIsTaken = resolvedSlug !== requestedSlug;
  const displayAddress = (value: string) => `${appHost}${workspaceBasePath(value)}`;

  useEffect(() => {
    if (isEditingAddress) addressRef.current?.focus();
  }, [isEditingAddress]);

  useEffect(() => {
    if (!canPreview) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void previewSlug(requestedSlug, controller.signal)
        .then(async (response) => {
          if (!response.ok || controller.signal.aborted) return;
          const receipt = slugPreviewReceipt.safeParse(await response.json());
          if (
            receipt.success &&
            receipt.data.requested === requestedSlug &&
            !controller.signal.aborted
          ) {
            setSlugPreview(receipt.data);
          }
        })
        .catch(() => {
          // Aborted or offline: the local address stays on screen.
        });
    }, SLUG_PREVIEW_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canPreview, previewRequestCount, previewSlug, requestedSlug]);

  useEffect(() => {
    if (fieldError) (fieldError.field === "name" ? nameRef : addressRef).current?.focus();
    if (submissionError) errorRef.current?.focus();
  }, [submissionError, fieldError]);

  async function submitWorkspace(submittedName: string, submittedSlug: string) {
    setSubmissionError(null);

    const response = await fetch("/api/workspaces", {
      body: JSON.stringify({
        name: submittedName,
        slug: submittedSlug,
      }),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    }).catch(() => null);

    if (response?.status === 401) {
      const destination = loginPath(onboardingWorkspacePath());
      startNavigation(destination);
      router.replace(destination);
      return;
    }

    if (response?.status === 201) {
      const receipt = creationReceipt.safeParse(await response.json().catch(() => null));
      if (receipt.success) {
        const destination = workspaceOnboardingPath(receipt.data.workspace.slug);
        if (receipt.data.redirectTo === destination) {
          startNavigation(destination);
          router.replace(destination);
          return;
        }
      }
    }

    if (response?.status === 409) setPreviewRequestCount((count) => count + 1);
    setSubmissionError(
      response?.status === 400 ? "rejected" : response?.status === 409 ? "taken" : "unconfirmed",
    );
    inFlightRef.current = false;
    setIsPending(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current || submissionError === "unconfirmed") return;

    const slug = customSlug ?? "";
    const parsed = createWorkspaceInputSchema.safeParse({ name, slug });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue.path[0] === "slug" ? "slug" : "name";
      setSubmissionError(null);
      setFieldError({
        field,
        message: workspaceFieldCopy[field][issue.code === "too_big" ? "tooLong" : "invalid"],
      });
      return;
    }

    setFieldError(null);
    inFlightRef.current = true;
    setIsPending(true);
    void submitWorkspace(name, slug);
  }

  return (
    <form
      aria-busy={isPending}
      onSubmit={handleSubmit}
      className="ui-sheet max-w-lg space-y-5 p-5 sm:p-6"
    >
      <div className="space-y-1.5">
        <label className="block space-y-1.5" htmlFor="workspace-name">
          <span className="type-label text-foreground">Workspace name</span>
          <input
            aria-describedby={fieldError?.field === "name" ? "workspace-name-error" : undefined}
            aria-invalid={fieldError?.field === "name" || undefined}
            id="workspace-name"
            type="text"
            name="name"
            required
            autoComplete="off"
            {...ignorePasswordManagers}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (fieldError?.field === "name") setFieldError(null);
            }}
            ref={nameRef}
            className="ui-input min-h-11"
          />
        </label>
        {fieldError?.field === "name" ? (
          <span className="block text-xs text-danger" id="workspace-name-error" role="alert">
            {fieldError.message}
          </span>
        ) : null}
      </div>

      <div className="space-y-1.5">
        {isEditingAddress ? (
          <>
            <label className="type-label block text-foreground" htmlFor="workspace-slug">
              Address
            </label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <div className="ui-prefixed-field flex min-h-11 min-w-0 flex-1 basis-64 items-center rounded-[14px] border border-border-control bg-sheet transition-[border-color,box-shadow] duration-150">
                <span
                  aria-hidden="true"
                  className="type-code shrink-0 select-none pl-3 text-muted max-md:text-base"
                  translate="no"
                >
                  {appHost}/w/
                </span>
                <input
                  aria-describedby={
                    fieldError?.field === "slug"
                      ? "workspace-slug-error workspace-address-status"
                      : "workspace-address-status"
                  }
                  aria-invalid={fieldError?.field === "slug" || undefined}
                  id="workspace-slug"
                  type="text"
                  name="slug"
                  autoCapitalize="none"
                  autoComplete="off"
                  {...ignorePasswordManagers}
                  spellCheck={false}
                  value={customSlug ?? derivedSlug}
                  onChange={(event) => {
                    setCustomSlug(event.target.value);
                    if (fieldError?.field === "slug") setFieldError(null);
                  }}
                  ref={addressRef}
                  className="type-code min-h-11 min-w-0 flex-1 border-0 bg-transparent py-2 pr-3 text-foreground outline-none"
                />
              </div>
              {customSlug !== null && customSlug !== derivedSlug ? (
                <button
                  className="ui-link-action"
                  disabled={isPending}
                  onClick={() => {
                    setCustomSlug(null);
                    if (fieldError?.field === "slug") setFieldError(null);
                    addressRef.current?.focus();
                  }}
                  type="button"
                >
                  Match name
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <p className="type-label text-foreground">Address</p>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <code
                className="type-code min-w-0 text-foreground [overflow-wrap:anywhere]"
                translate="no"
              >
                {displayAddress(resolvedSlug)}
              </code>
              <button
                aria-label="Change address"
                className="ui-link-action"
                disabled={isPending}
                onClick={() => setIsEditingAddress(true)}
                type="button"
              >
                Change
              </button>
            </div>
          </>
        )}
        <p aria-live="polite" className="text-xs text-muted" id="workspace-address-status">
          {addressIsTaken ? (
            <span translate="no">
              {displayAddress(requestedSlug)} is taken
              {isEditingAddress ? `, so this workspace gets ${displayAddress(resolvedSlug)}` : ""}.
            </span>
          ) : null}
        </p>
        {fieldError?.field === "slug" ? (
          <p className="text-xs text-danger" id="workspace-slug-error" role="alert">
            {fieldError.message}
          </p>
        ) : null}
      </div>

      {submissionError ? (
        <p
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          className="rounded-content border border-danger/20 bg-danger-soft px-4 py-3 text-[13px] leading-5 text-danger"
        >
          {submissionError === "unconfirmed"
            ? "We couldn’t confirm whether your workspace was created. Check Wallie home before trying again."
            : submissionError === "taken"
              ? addressTakenCopy
              : "Couldn’t create the workspace. Try again."}
        </p>
      ) : null}

      <div className="flex flex-col items-start gap-2">
        {submissionError === "unconfirmed" ? (
          <ButtonLink
            className="ui-button-primary min-h-11"
            href="/"
            prefetch={false}
            onNavigate={(event) => {
              event.preventDefault();
              window.location.assign("/");
            }}
          >
            Check Wallie home
          </ButtonLink>
        ) : (
          <>
            <p className="type-secondary text-muted">Next, connect GitHub and set up your agent.</p>
            <Button
              type="submit"
              disabled={isPending}
              className="ui-button-primary min-h-11 disabled:cursor-wait"
            >
              <ActionButtonLabel
                idle="Create workspace"
                pending={isPending}
                pendingLabel="Creating…"
              />
            </Button>
          </>
        )}
      </div>
    </form>
  );
}
