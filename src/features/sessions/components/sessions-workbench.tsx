import type { ComponentProps } from "react";

import { PageContainer } from "@/components/ui/page-shell";

export const sessionsCanvasClass =
  "min-h-[calc(100svh-var(--shell-scroll-padding)-env(safe-area-inset-bottom))] bg-sheet dark:bg-canvas";

// The plain utilities let `cn` drop the pill's tone chrome; `session-inline-status` (globals.css)
// carries the glyph rules as one class, since this repeats on every Board, List and Inbox row.
export const sessionInlineStatusClass =
  "session-inline-status items-baseline border-0 bg-transparent p-0 font-medium text-muted";

export function SessionsWorkbench(props: ComponentProps<typeof PageContainer>) {
  return (
    <div className={sessionsCanvasClass}>
      <PageContainer {...props} />
    </div>
  );
}
