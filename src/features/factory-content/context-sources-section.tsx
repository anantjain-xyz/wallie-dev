"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { Button, ButtonLink } from "@/components/ui/button";
import { ContentSection, ListSheet } from "@/components/ui/page-sections";
import { ContextRegistration } from "@/features/factory-content/content-actions";

/**
 * The Sources section with sources listed: "Add source" in the header opens the
 * add form as the first block of the sheet. The page opened at
 * #add-context-source (or while paging repository choices) starts with it open.
 * The server page passes only data here (no callbacks), so the form is built on
 * the client.
 */
export function ContextSourcesSection({
  children,
  defaultOpen = false,
  description,
  footer,
  registration,
}: {
  /** What the add form needs; omit when no source can be added. */
  registration?: {
    /** Remounts the form when the factory or repository page changes. */
    formKey: string;
    moreRepositoriesHref?: string;
    options: ComponentProps<typeof ContextRegistration>["options"];
    scope: ComponentProps<typeof ContextRegistration>["scope"];
  };
  children: ReactNode;
  defaultOpen?: boolean;
  description: ReactNode;
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const formRef = useRef<HTMLDivElement>(null);
  const focusForm = useRef(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const focusAddButton = useRef(false);
  useEffect(() => {
    const openFromHash = () => {
      if (window.location.hash !== "#add-context-source") return;
      focusForm.current = true;
      setOpen(true);
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);
  useEffect(() => {
    if (!open || !focusForm.current) return;
    focusForm.current = false;
    formRef.current?.scrollIntoView?.({ block: "start" });
    formRef.current
      ?.querySelector<HTMLElement>('[role=combobox], input:not([tabindex="-1"])')
      ?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    // After Cancel the form unmounts with focus inside it: return focus to the control that opened it.
    if (open || !focusAddButton.current) return;
    focusAddButton.current = false;
    addButtonRef.current?.focus();
  }, [open]);
  return (
    <ContentSection
      actions={
        registration && !open ? (
          <Button
            aria-controls="add-context-source"
            aria-expanded={false}
            className="ui-button"
            onClick={() => {
              focusForm.current = true;
              setOpen(true);
            }}
            ref={addButtonRef}
            type="button"
          >
            Add source
          </Button>
        ) : null
      }
      description={description}
      headingId="context-sources-heading"
      id="context-sources"
      title="Sources"
    >
      <ListSheet
        footer={footer}
        header={
          registration && open ? (
            <div
              className="scroll-mt-24 space-y-3"
              id="add-context-source"
              ref={formRef}
              tabIndex={-1}
            >
              <ContextRegistration
                key={registration.formKey}
                onCancel={() => {
                  focusAddButton.current = true;
                  setOpen(false);
                }}
                options={registration.options}
                scope={registration.scope}
              />
              {registration.moreRepositoriesHref ? (
                <ButtonLink className="ui-button" href={registration.moreRepositoriesHref}>
                  More repositories
                </ButtonLink>
              ) : null}
            </div>
          ) : undefined
        }
        label="Context sources"
      >
        {children}
      </ListSheet>
    </ContentSection>
  );
}
