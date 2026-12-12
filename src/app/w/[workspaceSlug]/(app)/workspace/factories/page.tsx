import {
  WorkspaceAreaPageView,
  type WorkspaceAreaSearchParams,
} from "@/features/settings/workspace-area-page";

type WorkspaceAreaFactoriesPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<WorkspaceAreaSearchParams>;
};

export default async function WorkspaceAreaFactoriesPage({
  params,
  searchParams,
}: WorkspaceAreaFactoriesPageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  return (
    <WorkspaceAreaPageView page="factories" searchParams={query} workspaceSlug={workspaceSlug} />
  );
}
