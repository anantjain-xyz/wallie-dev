import {
  WorkspaceAreaPageView,
  type WorkspaceAreaSearchParams,
} from "@/features/settings/workspace-area-page";

type WorkspaceAreaIntegrationsPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<WorkspaceAreaSearchParams>;
};

export default async function WorkspaceAreaIntegrationsPage({
  params,
  searchParams,
}: WorkspaceAreaIntegrationsPageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  return (
    <WorkspaceAreaPageView page="integrations" searchParams={query} workspaceSlug={workspaceSlug} />
  );
}
