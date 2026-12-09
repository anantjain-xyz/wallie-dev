"use client";

import { ArchiveIcon } from "@/components/shared/icons/archive-icon";
import { PencilIcon } from "@/components/shared/icons/pencil-icon";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** Viewports below Tailwind `sm` (640px) present the row actions as a bottom sheet. */
const PHONE_VIEWPORT_QUERY = "(max-width: 39.99rem)";

/**
 * Read at event time only (never during render), so server and client markup stay identical.
 */
export function isPhoneViewport() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(PHONE_VIEWPORT_QUERY).matches
  );
}

export type SessionRowSheetAction = "archive" | "rename" | "unarchive";

type SessionRowActionsSheetProps = {
  isArchived: boolean;
  /** Called once the sheet has closed, so the row can run the chosen action or restore focus. */
  onClosed: () => void;
  onOpenChange: (open: boolean) => void;
  onSelect: (action: SessionRowSheetAction) => void;
  open: boolean;
  sessionNumber: number;
  title: string;
};

// `!` because the unlayered coarse-pointer rule in globals.css sets every button to 44px.
const actionClassName =
  "flex min-h-12! w-full items-center gap-3 rounded-content px-3 text-left text-[15px] font-medium hover:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent active:bg-control-muted";

/**
 * Phone presentation of a session row's actions: a bottom action sheet titled with the
 * session number and full title, full-width 48px actions, destructive action last.
 */
export function SessionRowActionsSheet({
  isArchived,
  onClosed,
  onOpenChange,
  onSelect,
  open,
  sessionNumber,
  title,
}: SessionRowActionsSheetProps) {
  const archiveAction: SessionRowSheetAction = isArchived ? "unarchive" : "archive";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-sm"
        closeLabel="Close actions"
        onCloseAutoFocus={(event) => {
          // The row decides where focus goes: the trigger, the title editor, or the
          // archive confirmation it opens next.
          event.preventDefault();
          onClosed();
        }}
        title={
          <span className="break-words">
            <span className="font-mono text-muted">#{sessionNumber}</span> {title}
          </span>
        }
        variant="sheet"
      >
        <div aria-label={`Actions for session #${sessionNumber}`} className="grid" role="group">
          <button
            className={cn(actionClassName, "text-foreground")}
            onClick={() => onSelect("rename")}
            type="button"
          >
            <PencilIcon className="h-4 w-4 shrink-0" />
            Rename
          </button>
          <button
            className={cn(actionClassName, "text-danger")}
            onClick={() => onSelect(archiveAction)}
            type="button"
          >
            <ArchiveIcon className="h-4 w-4 shrink-0" />
            {isArchived ? "Unarchive" : "Archive"} session
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
