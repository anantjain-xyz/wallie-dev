import {
  WorkspaceAreaPageView,
  type WorkspaceAreaSearchParams,
} from "@/features/settings/workspace-area-page";

type WorkspaceAreaGeneralPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<WorkspaceAreaSearchParams>;
};

export default async function WorkspaceAreaGeneralPage({
  params,
  searchParams,
}: WorkspaceAreaGeneralPageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  return (
    <WorkspaceAreaPageView page="general" searchParams={query} workspaceSlug={workspaceSlug} />
  );
}
