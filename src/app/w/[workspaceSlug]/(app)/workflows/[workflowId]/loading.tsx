import { PAGE_WIDTH_WITH_NAV } from "@/components/ui/page-sections";
import { PageContainer } from "@/components/ui/page-shell";

export default function WorkflowEditorLoading() {
  return (
    <PageContainer className={PAGE_WIDTH_WITH_NAV}>
      <p role="status" className="text-sm text-muted">
        Loading workflow…
      </p>
    </PageContainer>
  );
}
