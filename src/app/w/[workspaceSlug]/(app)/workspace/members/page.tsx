import {
  WorkspaceAreaPageView,
  type WorkspaceAreaSearchParams,
} from "@/features/settings/workspace-area-page";

type WorkspaceAreaMembersPageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<WorkspaceAreaSearchParams>;
};

export default async function WorkspaceAreaMembersPage({
  params,
  searchParams,
}: WorkspaceAreaMembersPageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  return (
    <WorkspaceAreaPageView page="members" searchParams={query} workspaceSlug={workspaceSlug} />
  );
}
