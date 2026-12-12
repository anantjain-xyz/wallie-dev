"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { ignorePasswordManagers } from "@/components/ui/password-manager";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import {
  loginPath,
  onboardingWorkspacePath,
  workspaceBasePath,
  workspaceOnboardingPath,
} from "@/lib/routes";
import {
  createWorkspaceInputSchema,
  slugifyWorkspaceName,
  workspaceSlugPattern,
} from "@/lib/workspaces";

const workspaceAddressFormat =
  "Use lowercase letters or numbers, with single hyphens between words.";
const workspaceFieldCopy = {
  name: { invalid: "Enter a workspace name.", tooLong: "Use 80 characters or fewer for the name." },
  slug: { invalid: workspaceAddressFormat, tooLong: "Use 63 characters or fewer for the address." },
};
const creationReceipt = z.object({
  redirectTo: z.string(),
  workspace: z.object({ slug: z.string().regex(workspaceSlugPattern) }),
});

export function WorkspaceOnboardingForm() {
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const [submissionError, setSubmissionError] = useState<"rejected" | "unconfirmed" | null>(null);
  const [fieldError, setFieldError] = useState<{ field: "name" | "slug"; message: string } | null>(
    null,
  );
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const inFlightRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const derivedSlug = slugifyWorkspaceName(name);
  const customSlug = slug.trim();
  const previewSlug =
    customSlug.length <= 63 && workspaceSlugPattern.test(customSlug) ? customSlug : derivedSlug;

  useEffect(() => {
    if (isEditingAddress) addressRef.current?.focus();
  }, [isEditingAddress]);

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

    setSubmissionError(response?.status === 400 ? "rejected" : "unconfirmed");
    inFlightRef.current = false;
    setIsPending(false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current || submissionError === "unconfirmed") return;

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
    <form aria-busy={isPending} onSubmit={handleSubmit} className="max-w-lg space-y-5">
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

      <div className="space-y-2 rounded-content border border-border bg-control-hover px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <div className="min-w-0">
            <p className="type-label text-foreground">Workspace address preview</p>
            <code className="type-code text-muted [overflow-wrap:anywhere]" translate="no">
              {workspaceBasePath(previewSlug)}
            </code>
          </div>
          <button
            aria-controls="workspace-custom-address"
            aria-expanded={isEditingAddress}
            className="ui-link-action"
            disabled={isPending}
            onClick={() => {
              if (isEditingAddress) {
                setSlug("");
                if (fieldError?.field === "slug") setFieldError(null);
              }
              setIsEditingAddress(!isEditingAddress);
            }}
            type="button"
          >
            {isEditingAddress ? "Use suggested address" : "Edit address"}
          </button>
        </div>
        <div hidden={!isEditingAddress} id="workspace-custom-address">
          <label className="block space-y-1.5" htmlFor="workspace-slug">
            <span className="text-[13px] font-medium text-foreground">Custom address</span>
            <input
              aria-describedby={
                fieldError?.field === "slug"
                  ? "workspace-slug-error workspace-address-collision"
                  : "workspace-address-hint workspace-address-collision"
              }
              aria-invalid={fieldError?.field === "slug" || undefined}
              id="workspace-slug"
              type="text"
              name="slug"
              autoCapitalize="none"
              autoComplete="off"
              {...ignorePasswordManagers}
              spellCheck={false}
              value={slug}
              onChange={(event) => {
                setSlug(event.target.value);
                if (fieldError?.field === "slug") setFieldError(null);
              }}
              placeholder={derivedSlug}
              ref={addressRef}
              className="ui-input"
            />
          </label>
          {fieldError?.field !== "slug" ? (
            <p className="mt-1 text-xs text-muted" id="workspace-address-hint">
              {workspaceAddressFormat}
            </p>
          ) : null}
          {fieldError?.field === "slug" ? (
            <p className="mt-1 text-xs text-danger" id="workspace-slug-error" role="alert">
              {fieldError.message}
            </p>
          ) : null}
          <p className="mt-1 text-xs text-muted" id="workspace-address-collision">
            If this address is taken, Wallie adds a number.
          </p>
        </div>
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
            : "Couldn’t create the workspace. Try again."}
        </p>
      ) : null}

      <div className="flex flex-col items-start gap-2">
        {submissionError === "unconfirmed" ? (
          <Link
            className="ui-button-primary min-h-11"
            href="/"
            prefetch={false}
            onNavigate={(event) => {
              event.preventDefault();
              window.location.assign("/");
            }}
          >
            Check Wallie home
          </Link>
        ) : (
          <>
            <p className="type-secondary text-muted">Next, connect GitHub and set up your agent.</p>
            <button
              type="submit"
              disabled={isPending}
              className="ui-button-primary min-h-11 disabled:cursor-wait"
            >
              <ActionButtonLabel
                idle="Create workspace"
                pending={isPending}
                pendingLabel="Creating…"
              />
            </button>
          </>
        )}
      </div>
    </form>
  );
}
