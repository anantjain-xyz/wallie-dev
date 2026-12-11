/**
 * Backfill recent GitHub deployments of one repository into every factory
 * linked to it, through the same ingest path as the `deployment_status`
 * webhook (docs/architecture/factory-outcomes.md, "GitHub deployments").
 *
 * Pages `GET /repos/{owner}/{repo}/deployments?environment=…` back to the
 * cutoff (--days, default 30; at most --max-deployments, default 3000), then
 * reads each deployment's statuses with a repository-scoped GitHub App token
 * (Contents and Deployments read) and ingests them oldest first, so each
 * success credits the merges since the previous one. Re-running is safe:
 * statuses already recorded replay. Dry run by default; pass --apply to record.
 *
 *   node --env-file-if-exists=.env.local --import ./scripts/register-server-only.mjs \
 *     --import tsx scripts/backfill-github-deployments.ts \
 *     --repository owner/repo --repository-id 123456 [--environment Production] \
 *     [--days 30] [--max-deployments 3000] [--apply]
 *
 * Needs GITHUB_APP_* and the Supabase service key in the environment. Prints
 * counts and IDs only, never tokens or provider bodies.
 */
import { z } from "zod";

const argsSchema = z.object({
  repository: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/),
  repositoryId: z.coerce.number().int().positive().safe(),
  environment: z.string().min(1).max(255).default("Production"),
  days: z.coerce.number().int().min(1).max(365).default(30),
  maxDeployments: z.coerce.number().int().min(1).max(10_000).default(3000),
  apply: z.boolean(),
});

const deploymentsSchema = z.array(
  z.object({
    id: z.number().int().positive().safe(),
    sha: z.string(),
    environment: z.string(),
    created_at: z.string(),
  }),
);
const statusesSchema = z.array(
  z.object({ id: z.number().int().positive().safe(), state: z.string(), created_at: z.string() }),
);

function parseArgs(argv: string[]) {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag?.startsWith("--") || flags.has(flag)) throw new Error("invalid_args");
    if (flag === "--apply") {
      flags.set(flag, true);
      continue;
    }
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) throw new Error("invalid_args");
    flags.set(flag, value);
    i += 1;
  }
  return argsSchema.parse({
    repository: flags.get("--repository"),
    repositoryId: flags.get("--repository-id"),
    environment: flags.get("--environment"),
    days: flags.get("--days"),
    maxDeployments: flags.get("--max-deployments"),
    apply: flags.get("--apply") === true,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [owner, repo] = args.repository.split("/");
  const { resolveGitHubAppConfig } = await import("../src/features/github/config");
  const { mintDeploymentReadToken } = await import("../src/features/github/pr-verification-auth");
  const ingest = await import("../src/lib/factory-deployments/github-ingest");
  const { App } = await import("@octokit/app");

  const app = new App(resolveGitHubAppConfig());
  const { data: installation } = await app.octokit.request(
    "GET /repos/{owner}/{repo}/installation",
    { owner, repo, request: { signal: AbortSignal.timeout(20_000) } },
  );
  // Installation tokens last an hour; a month of deployments can take longer.
  let token = "";
  let mintedAt = 0;
  let compareCommits: ReturnType<typeof ingest.githubCompareCommits> | null = null;
  const currentToken = async () => {
    if (Date.now() - mintedAt > 45 * 60_000) {
      ({ token } = await mintDeploymentReadToken({
        installationId: installation.id,
        repositoryNumericId: args.repositoryId,
        signal: AbortSignal.timeout(20_000),
      }));
      mintedAt = Date.now();
      compareCommits = ingest.githubCompareCommits({ token, repositoryFullName: args.repository });
    }
    return token;
  };
  const read = async (path: string) => {
    const response = await fetch(`https://api.github.com/repos/${args.repository}${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${await currentToken()}`,
        "x-github-api-version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`github_${response.status}`);
    return response.json() as Promise<unknown>;
  };

  const environment = ingest.normalizeGitHubEnvironment(args.environment);
  if (environment !== ingest.githubTrackedDeploymentEnvironment) {
    throw new Error(`untracked_environment:${environment ?? "invalid"}`);
  }
  // GitHub lists deployments newest first.
  const cutoff = Date.now() - args.days * 24 * 60 * 60_000;
  const deployments: z.infer<typeof deploymentsSchema> = [];
  let truncated = false;
  for (let page = 1; ; page += 1) {
    const batch = deploymentsSchema.parse(
      await read(
        `/deployments?environment=${encodeURIComponent(args.environment)}&per_page=100&page=${page}`,
      ),
    );
    const recent = batch.filter((deployment) => Date.parse(deployment.created_at) >= cutoff);
    deployments.push(...recent);
    if (deployments.length >= args.maxDeployments) {
      truncated = true;
      deployments.length = args.maxDeployments;
      break;
    }
    if (batch.length < 100 || recent.length < batch.length) break;
  }
  deployments.reverse();
  console.log(
    `${deployments.length} deployments since ${new Date(cutoff).toISOString()}` +
      (truncated ? ` (stopped at --max-deployments ${args.maxDeployments})` : ""),
  );
  const counts: Record<string, number> = {};
  for (const deployment of deployments) {
    if (!/^[a-f0-9]{40}$/.test(deployment.sha)) continue;
    const statuses = statusesSchema
      .parse(await read(`/deployments/${deployment.id}/statuses?per_page=100`))
      .reverse();
    for (const status of statuses) {
      const outcome = ingest.githubDeploymentOutcome(status.state);
      if (!outcome) continue;
      const input = {
        installationId: installation.id,
        githubRepositoryId: args.repositoryId,
        repositoryFullName: args.repository,
        deploymentId: deployment.id,
        statusId: status.id,
        environment,
        outcome,
        sha: deployment.sha,
        occurredAt: status.created_at,
      };
      if (!args.apply) {
        counts.planned = (counts.planned ?? 0) + 1;
        console.log(`would record deployment ${deployment.id} status ${status.id} (${outcome})`);
        continue;
      }
      await currentToken();
      const results = await ingest.ingestGitHubDeploymentStatus(input, {
        compareCommits: compareCommits ?? undefined,
      });
      for (const result of results) {
        counts[result.disposition] = (counts[result.disposition] ?? 0) + 1;
        console.log(
          `deployment ${deployment.id} status ${status.id}: ${result.disposition} for factory ${result.factoryId}` +
            (result.includedCommits ? `, ${result.includedCommits} included commits` : ""),
        );
      }
    }
  }
  console.log(
    JSON.stringify({ apply: args.apply, deployments: deployments.length, truncated, counts }),
  );
}

main().catch((error: unknown) => {
  console.error(
    `GitHub deployment backfill failed: ${error instanceof Error ? error.message : "unknown_error"}`,
  );
  process.exitCode = 1;
});
