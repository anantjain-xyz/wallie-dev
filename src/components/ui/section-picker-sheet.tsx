"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type SectionPickerItem = {
  id: string;
  label: string;
  /** A route, or `#id` for a section of this page. */
  href: string;
  current: boolean;
  /** Before the label, e.g. a step number (`aria-hidden` inside). */
  leading?: ReactNode;
  /** After the label, e.g. a status badge. */
  trailing?: ReactNode;
};
export type SectionPickerGroup = { id: string; label?: string; items: SectionPickerItem[] };

function isPlainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

const rowClassName =
  "flex min-h-12 items-center gap-3 border-b border-border px-1 text-[15px]/6 text-foreground outline-none hover:bg-control-hover focus-visible:ring-2 focus-visible:ring-accent";

/** The sheet body of `SectionPicker`, loaded on first open. */
export function SectionPickerSheet({
  groups,
  onCloseAutoFocus,
  onOpenChange,
  onSelect,
  open,
  title,
}: {
  groups: readonly SectionPickerGroup[];
  onCloseAutoFocus: (event: Event) => void;
  onOpenChange: (open: boolean) => void;
  onSelect: (item: SectionPickerItem) => void;
  open: boolean;
  title: string;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        bodyClassName="mt-3"
        closeLabel="Close"
        onCloseAutoFocus={onCloseAutoFocus}
        title={title}
        variant="sheet"
      >
        <nav aria-label={title} className="border-t border-border">
          {groups.map((group) => (
            <div key={group.id}>
              {group.label ? (
                <p
                  className="type-label border-b border-border px-1 pt-3 pb-1.5 text-muted"
                  id={`section-picker-group-${group.id}`}
                >
                  {group.label}
                </p>
              ) : null}
              <ul
                aria-labelledby={group.label ? `section-picker-group-${group.id}` : undefined}
                className="flex flex-col"
              >
                {group.items.map((item) => {
                  const content = (
                    <>
                      {item.leading}
                      <span className={cn("min-w-0 flex-1", item.current && "font-semibold")}>
                        {item.label}
                      </span>
                      {item.trailing}
                      {item.current ? <CheckIcon className="size-5 shrink-0 text-accent" /> : null}
                    </>
                  );
                  return (
                    <li key={item.id}>
                      {item.href.startsWith("#") ? (
                        <a
                          aria-current={item.current ? "location" : undefined}
                          className={rowClassName}
                          href={item.href}
                          onClick={(event) => {
                            if (!isPlainClick(event)) return;
                            event.preventDefault();
                            onSelect(item);
                          }}
                        >
                          {content}
                        </a>
                      ) : (
                        <Link
                          aria-current={item.current ? "page" : undefined}
                          className={rowClassName}
                          href={item.href}
                          // Closes the sheet only when the link navigates here (not for a new tab).
                          onNavigate={() => onSelect(item)}
                          prefetch={false}
                        >
                          {content}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      </DialogContent>
    </Dialog>
  );
}
