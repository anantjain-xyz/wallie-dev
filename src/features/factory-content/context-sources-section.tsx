"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { ContentSection, ListSheet } from "@/components/ui/page-sections";

/**
 * The Sources section with sources listed: "Add source" in the header opens the
 * add form as the first block of the sheet. The page opened at
 * #add-context-source (or while paging repository choices) starts with it open.
 */
export function ContextSourcesSection({
  addForm,
  children,
  defaultOpen = false,
  description,
  footer,
}: {
  addForm?: (close: () => void) => ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  description: ReactNode;
  footer?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const formRef = useRef<HTMLDivElement>(null);
  const focusForm = useRef(false);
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
  return (
    <ContentSection
      actions={
        addForm && !open ? (
          <button
            aria-controls="add-context-source"
            aria-expanded={false}
            className="ui-button"
            onClick={() => {
              focusForm.current = true;
              setOpen(true);
            }}
            type="button"
          >
            Add source
          </button>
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
          addForm && open ? (
            <div className="scroll-mt-24" id="add-context-source" ref={formRef} tabIndex={-1}>
              {addForm(() => setOpen(false))}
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
