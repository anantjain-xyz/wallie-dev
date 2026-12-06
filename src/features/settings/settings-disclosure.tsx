"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

const DISCLOSURE_SELECTOR = "details[data-settings-disclosure]";

/**
 * Opens the collapsed settings section that `target` is, or sits in, so an
 * in-page jump lands on its form instead of on a closed summary row.
 */
export function openSettingsDisclosure(target: Element) {
  const own = target.querySelector<HTMLDetailsElement>(`:scope > ${DISCLOSURE_SELECTOR}`);
  if (own) own.open = true;
  for (
    let ancestor = target.closest<HTMLDetailsElement>(DISCLOSURE_SELECTOR);
    ancestor;
    ancestor = ancestor.parentElement?.closest<HTMLDetailsElement>(DISCLOSURE_SELECTOR) ?? null
  ) {
    ancestor.open = true;
  }
}

/**
 * The collapsible body of a settings `Section`. Below `sm` it is a summary row
 * that expands to the section; from `sm` up the summary is hidden and the
 * content always shows (see `.settings-disclosure` in globals.css), so the
 * server renders the same markup for every viewport.
 *
 * `open` opens the section when it turns true (errors, unsaved edits) and never
 * closes it, so a section does not snap shut under the person after a save.
 */
export function SettingsDisclosure({
  children,
  open = false,
  summary,
}: {
  children: ReactNode;
  open?: boolean;
  summary: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const [initiallyOpen] = useState(open);

  useEffect(() => {
    if (open && details.current) details.current.open = true;
  }, [open]);

  return (
    <details
      className="settings-disclosure group/disclosure"
      data-settings-disclosure=""
      open={initiallyOpen}
      ref={details}
    >
      {summary}
      {children}
    </details>
  );
}
