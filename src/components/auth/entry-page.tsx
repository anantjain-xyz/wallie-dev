import type { ReactNode } from "react";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";

export function EntryPage({ children, title }: { children: ReactNode; title: string }) {
  return (
    <div className="min-h-[100svh] bg-sheet dark:bg-canvas">
      <PageContainer className="max-w-[37rem] px-5 pt-8 sm:px-6 sm:pt-20">
        <PageHeader className="mb-4 sm:mb-5" title={title} />
        <div className="min-w-0 space-y-4 border-t border-border pt-4">{children}</div>
      </PageContainer>
    </div>
  );
}
