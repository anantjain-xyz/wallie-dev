"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import { cn } from "@/lib/utils";

/**
 * An Access section whose one action opens a create form at the top of the
 * section's sheet. The list (or empty line) follows in the same sheet, so the
 * section keeps one sheet. Every action on Access commits immediately; this
 * only shows and hides the form.
 *
 * `formId` is the form's anchor (`approve-grant`): a link to `#formId` opens
 * the form and moves focus into it.
 *
 * `holdOpen` is set while the form panel shows a one-time secret: the panel
 * stays open, even if it was closed while the request was pending, and the
 * toggle is removed, so the secret leaves only through its Done button.
 */
export function AccessFormSection({
  actionLabel,
  after,
  children,
  count,
  description,
  form,
  formId,
  formLabel,
  formPosition = "start",
  holdOpen = false,
  id,
  initiallyOpen = false,
  primary = false,
  title,
}: {
  actionLabel: string;
  /** A read-only `SectionPanel` placed after the sheet. */
  after?: ReactNode;
  children?: ReactNode;
  count?: number;
  description?: ReactNode;
  /** The create form, or null when the section is blocked or read-only. */
  form: ReactNode;
  formId?: string;
  formLabel?: string;
  /** `end` places the form after the section's content (a record's details). */
  formPosition?: "start" | "end";
  /** The panel shows a one-time secret: keep it open and hide the toggle. */
  holdOpen?: boolean;
  id: string;
  initiallyOpen?: boolean;
  /** The action is the page's one primary button (only while the form is closed). */
  primary?: boolean;
  title: string;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const generatedId = useId();
  const panelId = formId ?? `${generatedId}-form`;
  const panel = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const hasForm = Boolean(form);
  const [held, setHeld] = useState(holdOpen);
  // A secret that arrives after Cancel reopens the panel, so Done returns to the form.
  if (held !== holdOpen) {
    setHeld(holdOpen);
    if (holdOpen) setOpen(true);
  }
  const shown = open || holdOpen;

  // Keyed on whether a form exists, not on the form element: a refresh passes
  // a new element, and must not replay an old `#formId` after Cancel.
  useEffect(() => {
    if (!formId || !hasForm) return;
    const openFromHash = () => {
      if (window.location.hash !== `#${formId}`) return;
      focusOnOpen.current = true;
      setOpen(true);
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [formId, hasForm]);

  useEffect(() => {
    if (!open || !focusOnOpen.current || !panel.current) return;
    focusOnOpen.current = false;
    panel.current.scrollIntoView?.({ block: "start" });
    panel.current.focus({ preventScroll: true });
  }, [open]);

  const formPanel = form ? (
    <div
      aria-label={formLabel}
      className="min-w-0 scroll-mt-24 p-4 outline-none sm:p-5"
      hidden={!shown}
      id={panelId}
      ref={panel}
      role={formLabel ? "region" : undefined}
      tabIndex={-1}
    >
      {form}
    </div>
  ) : null;
  const sheet = (
    <div className="ui-sheet min-w-0 divide-y divide-border">
      {formPosition === "start" ? formPanel : null}
      {children}
      {formPosition === "end" ? formPanel : null}
    </div>
  );

  return (
    <ContentSection
      actions={
        form && !holdOpen ? (
          <Button
            aria-controls={panelId}
            aria-expanded={open}
            className={cn("ui-button", primary && !open && "ui-button-primary")}
            onClick={() => {
              focusOnOpen.current = !open;
              setOpen(!open);
            }}
            type="button"
          >
            {open ? "Cancel" : actionLabel}
          </Button>
        ) : null
      }
      className="scroll-mt-24"
      count={count}
      description={description}
      headingId={`${id}-heading`}
      id={id}
      title={title}
    >
      {sheet}
      {after}
    </ContentSection>
  );
}
