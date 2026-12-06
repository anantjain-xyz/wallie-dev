"use client";

import { type RefObject, useRef } from "react";

import { MoreIcon } from "@/components/shared/icons/more-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Phone-only overflow for secondary artifact tools, loaded lazily by the panel.
 * `raw` is the raw view's tab label; `evidence` is the evidence region's open
 * state. Either is omitted when that item does not apply.
 */
export function ArtifactToolsMenu({
  evidence,
  evidenceRegion,
  onEvidence,
  onRaw,
  raw,
  rawTab,
  triggerRef,
}: {
  evidence?: boolean;
  evidenceRegion: RefObject<HTMLElement | null>;
  onEvidence: () => void;
  onRaw: () => void;
  raw?: string;
  rawTab: () => HTMLElement | undefined;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const chosen = useRef<"raw" | "evidence" | null>(null);
  const label = "More artifact tools";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={label}
          className="ui-icon-button size-11"
          ref={triggerRef}
          type="button"
        >
          <MoreIcon aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        label={label}
        onCloseAutoFocus={(event) => {
          const region = evidenceRegion.current;
          const target =
            chosen.current === "raw"
              ? rawTab()
              : chosen.current === "evidence" && region?.hidden === false
                ? region
                : null;
          chosen.current = null;
          if (!target) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        {raw ? (
          <DropdownMenuItem
            className="min-h-11"
            onSelect={() => {
              chosen.current = "raw";
              onRaw();
            }}
          >
            View {raw}
          </DropdownMenuItem>
        ) : null}
        {evidence !== undefined ? (
          <DropdownMenuItem
            className="min-h-11"
            onSelect={() => {
              chosen.current = "evidence";
              onEvidence();
            }}
          >
            {evidence ? "Hide evidence" : "Show evidence"}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
