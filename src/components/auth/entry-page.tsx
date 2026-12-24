import type { ReactNode } from "react";

import { PageContainer, PageHeader } from "@/components/ui/page-shell";

export function EntryPage({ children, title }: { children: ReactNode; title: string }) {
  return (
    <div className="min-h-[100svh] bg-page">
      <PageContainer className="max-w-[40rem] px-4 pt-7 sm:px-6 sm:pt-20">
        <div className="ui-sheet p-5 sm:p-7">
          <PageHeader className="mb-4 sm:mb-5" title={title} />
          <div className="min-w-0 space-y-4 border-t border-border pt-4">{children}</div>
        </div>
      </PageContainer>
    </div>
  );
}
