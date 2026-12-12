import {
  WorkspaceAreaPageView,
  type WorkspaceAreaSearchParams,
} from "@/features/settings/workspace-area-page";

type WorkspaceAreaAccessPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<WorkspaceAreaSearchParams>;
};

export default async function WorkspaceAreaAccessPage({
  params,
  searchParams,
}: WorkspaceAreaAccessPageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  return <WorkspaceAreaPageView page="access" searchParams={query} workspaceSlug={workspaceSlug} />;
}
