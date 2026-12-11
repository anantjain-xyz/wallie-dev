import "server-only";

import {
  githubCompareCommits,
  githubDeploymentOutcome,
  githubTrackedDeploymentEnvironment,
  ingestGitHubDeploymentStatus,
  normalizeGitHubEnvironment,
  type CompareCommits,
} from "@/lib/factory-deployments/github-ingest";

import { mintDeploymentReadToken } from "./pr-verification-auth";
import { deploymentStatusEventSchema } from "./webhook-payloads";

/**
 * Records a signature-verified `deployment_status` delivery. Returns false only
 * for a payload that does not parse; statuses Wallie does not track (another
 * environment, `inactive`, no installation) are accepted and ignored.
 */
export async function captureGitHubDeploymentStatus(payload: unknown): Promise<boolean> {
  const parsed = deploymentStatusEventSchema.safeParse(payload);
  if (!parsed.success) return false;
  const { installation, repository, deployment, deployment_status: status } = parsed.data;
  const outcome = githubDeploymentOutcome(status.state);
  const environment = normalizeGitHubEnvironment(deployment.environment);
  if (!installation || !outcome || environment !== githubTrackedDeploymentEnvironment) return true;

  // The token is minted at most once per delivery, only when a successful
  // deployment has a previous one to compare against, and only for this
  // repository. Every comparison shares one deadline inside the delivery's
  // budget; a slow compare falls back to exact-commit linking.
  let token: Promise<string> | undefined;
  const compareCommits: CompareCommits = async (range, signal) => {
    token ??= mintDeploymentReadToken({
      installationId: installation.id,
      repositoryNumericId: repository.id,
      signal,
    }).then((credential) => credential.token);
    return githubCompareCommits({
      token: await token,
      repositoryFullName: repository.full_name,
      signal,
    })(range);
  };
  await ingestGitHubDeploymentStatus(
    {
      installationId: installation.id,
      githubRepositoryId: repository.id,
      repositoryFullName: repository.full_name,
      deploymentId: deployment.id,
      statusId: status.id,
      environment,
      outcome,
      sha: deployment.sha,
      occurredAt: status.created_at,
    },
    { compareCommits },
  );
  return true;
}
