"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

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

  useEffect(() => {
    if (!formId || !form) return;
    const openFromHash = () => {
      if (window.location.hash !== `#${formId}`) return;
      focusOnOpen.current = true;
      setOpen(true);
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [form, formId]);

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
      hidden={!open}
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
        form ? (
          <button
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
          </button>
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
