"use client";

import dynamic from "next/dynamic";
import { useRef, useState, type ReactNode } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import type { SectionPickerGroup, SectionPickerItem } from "@/components/ui/section-picker-sheet";
import { cn } from "@/lib/utils";

export type { SectionPickerGroup, SectionPickerItem };

const loadSheet = () => import("@/components/ui/section-picker-sheet");

// The sheet only appears after a tap, and the trigger sits in the shell on every Factory route.
const LazySectionPickerSheet = dynamic(() => loadSheet().then((mod) => mod.SectionPickerSheet), {
  ssr: false,
});

/**
 * Opens the target section of an in-page jump: every closed `<details>` around it opens, the
 * page moves to it as a hash link would (the root's `scroll-padding` keeps it clear of the sticky
 * header), and focus moves to its heading.
 */
export function jumpToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  for (let details = target.closest("details"); details; ) {
    details.open = true;
    details = details.parentElement?.closest("details") ?? null;
  }
  if (window.location.hash === `#${id}`) target.scrollIntoView({ block: "start" });
  else window.location.hash = id;
  const heading = target.matches("h1, h2, h3, h4, h5, h6")
    ? target
    : target.querySelector<HTMLElement>("h1, h2, h3, h4, h5, h6");
  const focusable = heading ?? target;
  if (!focusable.hasAttribute("tabindex")) focusable.setAttribute("tabindex", "-1");
  focusable.focus({ preventScroll: true });
}

/**
 * A select-style button standing in for a list of sections that does not fit on a phone: it
 * shows the current section and opens every section in a bottom sheet. Items whose `href`
 * starts with `#` jump within the page (see `jumpToSection`); the others are route links that
 * close the sheet as they navigate. Hide it with a responsive class where the full list shows.
 */
export function SectionPicker({
  className,
  groups,
  hiddenPrefix,
  meta,
  title,
  value,
}: {
  className?: string;
  groups: readonly SectionPickerGroup[];
  /** Screen-reader-only text before the value, e.g. "Factory view:". */
  hiddenPrefix?: string;
  /** Secondary text at the end of the button, e.g. "4 of 9". */
  meta?: ReactNode;
  /** The sheet's title and its list's accessible name. */
  title: string;
  value: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const afterClose = useRef<(() => void) | null>(null);

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn("ui-select-trigger min-h-11 w-full min-w-0 font-medium", className)}
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        onFocus={() => void loadSheet()}
        onPointerDown={() => void loadSheet()}
        ref={trigger}
        type="button"
      >
        <span className="min-w-0 truncate">
          {hiddenPrefix ? <span className="sr-only">{hiddenPrefix}</span> : null}
          {hiddenPrefix ? " " : null}
          {value}
        </span>
        {/* Keeps the value and meta as separate words in the button's name. */}{" "}
        <span className="flex shrink-0 items-center gap-2 font-normal text-muted">
          {meta}
          {meta ? " " : null}
          <ChevronDownIcon className="size-4" />
        </span>
      </button>
      {mounted ? (
        <LazySectionPickerSheet
          groups={groups}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const next = afterClose.current;
            afterClose.current = null;
            if (next) next();
            else trigger.current?.focus();
          }}
          onOpenChange={setOpen}
          onSelect={(item) => {
            // A route link moves focus with the navigation; a jump lands on the section heading.
            afterClose.current = item.href.startsWith("#")
              ? () => jumpToSection(item.href.slice(1))
              : () => {};
            setOpen(false);
          }}
          open={open}
          title={title}
        />
      ) : null}
    </>
  );
}
