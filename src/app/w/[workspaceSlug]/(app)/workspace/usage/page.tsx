import {
  WorkspaceAreaPageView,
  type WorkspaceAreaSearchParams,
} from "@/features/settings/workspace-area-page";

type WorkspaceAreaUsagePageProps = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<WorkspaceAreaSearchParams>;
};

export default async function WorkspaceAreaUsagePage({
  params,
  searchParams,
}: WorkspaceAreaUsagePageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  return <WorkspaceAreaPageView page="usage" searchParams={query} workspaceSlug={workspaceSlug} />;
}
