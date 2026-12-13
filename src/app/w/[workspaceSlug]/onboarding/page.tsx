import { notFound, redirect } from "next/navigation";

import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { GitHubLinkExisting } from "@/features/github/github-link-existing-form";
import { loadWorkspaceOnboardingDataForContext } from "@/features/onboarding/data";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import { loginPath, workspaceFactoryDefinitionPath } from "@/lib/routes";

type WorkspaceOnboardingPageProps = {
  params: Promise<{
    workspaceSlug: string;
  }>;
  searchParams?: Promise<{ github?: string | string[]; reason?: string | string[] }>;
};

export default async function WorkspaceOnboardingPage({
  params,
  searchParams,
}: WorkspaceOnboardingPageProps) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const authenticatedContext = await loadAuthenticatedWorkspaceContext(workspaceSlug);
  const result = await loadWorkspaceOnboardingDataForContext(authenticatedContext);

  if (!result.ok) {
    if (result.status === 401) {
      redirect(loginPath(`/w/${workspaceSlug}/onboarding`));
    }

    notFound();
  }

  const defaultFactory = result.data.canManage
    ? (await loadActiveWorkspaceFactoryOptions(workspaceSlug)).find(({ isDefault }) => isDefault)
    : undefined;
  return (
    <OnboardingPageClient
      defaultPipelineHref={
        defaultFactory
          ? workspaceFactoryDefinitionPath(workspaceSlug, { factory: defaultFactory.id })
          : undefined
      }
      githubLinkExisting={
        <GitHubLinkExisting
          canManage={result.data.canManage}
          github={result.data.github}
          source="onboarding"
          workspaceId={result.data.workspace.id}
        />
      }
      githubReason={query?.reason}
      githubStatus={query?.github}
      initialData={result.data}
      initialNow={new Date().toISOString()}
      key={`${authenticatedContext.user.id}:${result.data.workspace.id}`}
    />
  );
}
