import { PageContainer, PageHeader } from "@/components/ui/page-shell";

export default function AutomationsLoading() {
  return (
    <PageContainer>
      <PageHeader title="Automations" />
      <p className="ui-sheet p-4 text-sm text-muted sm:p-5" role="status">
        Loading automations…
      </p>
    </PageContainer>
  );
}
