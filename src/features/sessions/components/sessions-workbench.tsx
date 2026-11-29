import type { ComponentProps } from "react";

import { PageContainer } from "@/components/ui/page-shell";

export const sessionsCanvasClass =
  "min-h-[calc(100svh-var(--shell-scroll-padding)-env(safe-area-inset-bottom))] bg-sheet dark:bg-canvas";

export const sessionInlineStatusClass =
  "items-baseline border-0 bg-transparent p-0 font-medium text-muted [&>span]:whitespace-normal [&>svg]:relative [&>svg]:top-0.5 data-[tone=attention]:[&>svg]:text-accent data-[tone=danger]:[&>svg]:text-danger data-[tone=success]:[&>svg]:text-success data-[tone=warning]:[&>svg]:text-warning";

export function SessionsWorkbench(props: ComponentProps<typeof PageContainer>) {
  return (
    <div className={sessionsCanvasClass}>
      <PageContainer {...props} />
    </div>
  );
}
