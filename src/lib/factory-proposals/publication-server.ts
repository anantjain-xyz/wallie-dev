import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { mintSandboxRepositoryToken } from "@/features/github/sandbox-token";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import {
  CanonicalPrApiError,
  createCanonicalPrApi,
  type CanonicalPullRequest,
} from "@/lib/pipeline/canonical-pr-api";
import type { Database } from "@/lib/supabase/database.types";

import { factoryProposalUuidSchema as id } from "./contracts";
import {
  factoryImprovementPublicationSchema,
  improvementPublicationTargetSchema,
  type FactoryImprovementPublication,
  type ImprovementPublicationTargetCommand,
} from "./publication-contracts";
import {
  createImprovementPublicationGitHub,
  ImprovementPublicationGitHubError,
} from "./publication-github";

type FactoryScope = {
  client: SupabaseClient<Database>;
  workspaceId: string;
  factoryId: string;
  actorUserId: string;
  signal: AbortSignal;
};
export type PublicationScope = FactoryScope & { proposalId: string; proposalRevisionId: string };
type PublicationDependencies = {
  getToken: (publication: FactoryImprovementPublication) => Promise<string>;
  fetcher: typeof fetch;
};
type PublicationResult = {
  publication: FactoryImprovementPublication;
  state: "pending" | "published";
  replay: boolean;
};
type PullState = NonNullable<FactoryImprovementPublication["pullRequest"]>["state"];
type Step =
  | { action: "freeze_base"; values: { baseCommitSha: string; baseTreeSha: string } }
  | { action: "pin_head"; values: { headCommitSha: string; headTreeSha: string } }
  | {
      action: "record_pr";
      values: { pullNumber: number; pullUrl: string; pullState: PullState };
    }
  | {
      action: "authorize_head" | "arm_create" | "reset_create" | "release";
      values: Record<string, never>;
    };

const claimSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("claimed"),
    publication: factoryImprovementPublicationSchema,
    claim: z.object({ id, expiresAt: z.string().datetime({ offset: true }) }),
    candidateDefinitionJson: z.string().nullable(),
  }),
  z.object({
    status: z.enum(["published", "busy"]),
    publication: factoryImprovementPublicationSchema,
    claim: z.null(),
    candidateDefinitionJson: z.null(),
  }),
]);

class PublicationError extends Error {
  constructor(readonly code: "PT409" | "PT502") {
    super("Could not verify the factory improvement publication.");
  }
}

function normalizedFactoryScope(scope: FactoryScope): FactoryScope {
  return {
    ...scope,
    workspaceId: scope.workspaceId.toLowerCase(),
    factoryId: scope.factoryId.toLowerCase(),
    actorUserId: scope.actorUserId.toLowerCase(),
  };
}

export function normalizedPublicationScope(scope: PublicationScope): PublicationScope {
  return {
    ...normalizedFactoryScope(scope),
    proposalId: scope.proposalId.toLowerCase(),
    proposalRevisionId: scope.proposalRevisionId.toLowerCase(),
  };
}

function factoryArguments({ workspaceId, factoryId, actorUserId }: FactoryScope) {
  return { p_workspace_id: workspaceId, p_factory_id: factoryId, p_actor_user_id: actorUserId };
}

export function proposalArguments(scope: PublicationScope) {
  return {
    ...factoryArguments(scope),
    p_proposal_id: scope.proposalId,
    p_proposal_revision_id: scope.proposalRevisionId,
  };
}

function publicationInScope(publication: FactoryImprovementPublication, scope: PublicationScope) {
  if (
    publication.proposalId !== scope.proposalId ||
    publication.proposalRevisionId !== scope.proposalRevisionId ||
    publication.target.headBranch !==
      `wallie/improvements/${scope.factoryId}/${scope.proposalRevisionId}` ||
    publication.target.configPath !== `.wallie/factory-definitions/${scope.factoryId}.json`
  ) {
    throw new PublicationError("PT409");
  }
  return publication;
}

export async function setFactoryImprovementPublicationTarget(
  input: FactoryScope,
  command: ImprovementPublicationTargetCommand,
) {
  const scope = normalizedFactoryScope(input);
  const { data, error, status } = await scope.client
    .rpc("set_factory_improvement_publication_target", {
      ...factoryArguments(scope),
      p_repository_id: command.repositoryId,
      p_base_branch: command.baseBranch,
    })
    .abortSignal(scope.signal);
  if (error) throw status === 0 ? new PublicationError("PT502") : error;
  const target = improvementPublicationTargetSchema.parse(data);
  if (
    target.repositoryId !== command.repositoryId ||
    target.baseBranch !== command.baseBranch ||
    target.configPath !== `.wallie/factory-definitions/${scope.factoryId}.json`
  )
    throw new PublicationError("PT409");
  return target;
}

async function readStoredPublication(scope: PublicationScope) {
  const { data, error, status } = await scope.client
    .rpc("get_factory_improvement_publication", proposalArguments(scope))
    .abortSignal(scope.signal);
  if (error) throw status === 0 ? new PublicationError("PT502") : error;
  return data === null
    ? null
    : publicationInScope(factoryImprovementPublicationSchema.parse(data), scope);
}

/**
 * GitHub webhooks keep the recorded pull request state current. A record that no
 * webhook has reached can predate that, or miss a change made while it was being
 * saved, so its first read asks GitHub and saves the answer. So does a read of one
 * whose reports from the same second are not settled yet. When GitHub cannot
 * answer, the recorded state stands and the next read tries again.
 */
export async function readFactoryImprovementPublication(
  input: PublicationScope,
  dependencies: Partial<PublicationDependencies> = {},
) {
  const scope = normalizedPublicationScope(input);
  const publication = await readStoredPublication(scope);
  const recorded = publication?.pullRequest;
  if (!publication || !recorded || recorded.updatedAt !== null || recorded.state === "merged")
    return publication;

  const { target } = publication;
  const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(5_000)]);
  try {
    const token = await (dependencies.getToken
      ? dependencies.getToken(publication)
      : mintSandboxRepositoryToken({
          installationId: target.installationId,
          repositoryId: target.repositoryNumericId,
          repositoryFullName: target.repositoryFullName,
          purpose: "pull-request-read",
          signal,
        }));
    const github = createCanonicalPrApi({
      repositoryFullName: target.repositoryFullName,
      repositoryNumericId: target.repositoryNumericId,
      branchName: target.headBranch,
      baseBranch: target.baseBranch,
      token,
      signal,
      fetcher: dependencies.fetcher,
    });
    const identity = {
      target_workspace_id: scope.workspaceId,
      target_repository_id: target.repositoryId,
      target_branch_name: target.headBranch,
    };
    const pull = await github.get(recorded.number);
    const report = {
      ...identity,
      source_pull_request_number: pull.number,
      source_pull_request_state: pull.state,
      source_is_draft: pull.draft,
      source_updated_at: pull.updatedAt,
    };
    // The webhook's own write path, so a newer event that lands first wins.
    const { error } = await scope.client
      .rpc("apply_github_pull_request_event", { ...report, source_pull_request_url: pull.url })
      .abortSignal(signal);
    if (error) throw error;
    // An event from the same second cannot be ordered against this read. Only a
    // read begun after the database reserves it may settle the two.
    const { data: observation, error: observationError } = await scope.client
      .rpc("begin_github_pull_request_observation", report)
      .abortSignal(signal);
    if (observationError) throw observationError;
    if (observation) {
      const settled = await github.get(recorded.number);
      const { error: finishError } = await scope.client
        .rpc("finish_github_pull_request_observation", {
          ...identity,
          source_pull_request_number: settled.number,
          source_pull_request_url: settled.url,
          source_pull_request_state: settled.state,
          source_is_draft: settled.draft,
          source_updated_at: settled.updatedAt,
          observation_token: observation,
        })
        .abortSignal(signal);
      if (finishError) throw finishError;
    }
    return await readStoredPublication({ ...scope, signal });
  } catch (error) {
    console.warn("[factory-proposals] could not refresh the improvement pull request", {
      publicationId: publication.id,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return publication;
  }
}

function comparisonLine(
  label: string,
  comparison: FactoryImprovementPublication["comparisons"]["targeted"],
) {
  const percent = (value: number | null) => (value === null ? "unavailable" : `${value / 100}%`);
  const { baseline, candidate } = comparison;
  return `| ${label} | \`${comparison.experimentId}\` | ${comparison.resolvedPairs}/${comparison.plannedPairs} | ${comparison.independentTasks} | ${percent(baseline.passRateBps)} → ${percent(candidate.passRateBps)} | ${baseline.meanCostUsd ?? "unavailable"} → ${candidate.meanCostUsd ?? "unavailable"} | ${baseline.p95LatencyMs ?? "unavailable"} → ${candidate.p95LatencyMs ?? "unavailable"} |`;
}

function pullRequestBody(publication: FactoryImprovementPublication) {
  const { base, candidate, cohort, comparisons, proposalRevisionId, validationId } = publication;
  return `## Tested factory configuration

- Proposal revision \`${proposalRevisionId}\`
- Validation receipt \`${validationId}\`
- Baseline activation ${base.activationNumber}, definition \`${base.revisionId}\`, SHA-256 \`${base.digest}\`
- Candidate definition \`${candidate.revisionId}\`, SHA-256 \`${candidate.digest}\`
- Failure cohort \`${cohort.id}\` and diagnosis \`${cohort.diagnosisId}\` cite ${cohort.citedCount} retained runs. Evidence digest \`${cohort.evidenceDigest}\`

| Suite | Frozen experiment | Compared pairs | Independent tasks | Pass rate | Mean cost (USD) | P95 latency (ms) |
| --- | --- | --- | --- | --- | --- | --- |
${comparisonLine("Targeted", comparisons.targeted)}
${comparisonLine("Held out", comparisons.holdout)}

## Expected rollout

An authorized person reviews the exact candidate and explicitly adopts it in Wallie after review. Adoption applies to future factory admissions. Compare their outcomes with the recorded baseline and use the shared factory rollback if outcomes degrade.
`;
}

function publicationFailure(error: unknown) {
  if (error instanceof PublicationError) return error;
  if (error instanceof CanonicalPrApiError) {
    return new PublicationError(
      error.code === "pr_identity_conflict" || error.code === "pr_multiple_matches"
        ? "PT409"
        : "PT502",
    );
  }
  if (error instanceof ImprovementPublicationGitHubError) {
    const identityConflict = [
      "repository_mismatch",
      "base_mismatch",
      "head_conflict",
      "pull_request_conflict",
    ].includes(error.code);
    return new PublicationError(identityConflict ? "PT409" : "PT502");
  }
  if (error && typeof error === "object" && "code" in error) return error;
  if (error instanceof Error) return new PublicationError("PT502");
  return error;
}

export async function publishFactoryImprovement(
  input: PublicationScope,
  dependencies: Partial<PublicationDependencies> = {},
): Promise<PublicationResult> {
  const scope = normalizedPublicationScope(input);
  const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(100_000)]);
  const { data, error, status } = await scope.client
    .rpc("claim_factory_improvement_publication", proposalArguments(scope))
    .abortSignal(signal);
  if (error) throw status === 0 ? new PublicationError("PT502") : error;
  const claim = claimSchema.parse(data);
  let publication = publicationInScope(claim.publication, scope);
  if (claim.status !== "claimed") {
    return {
      publication,
      state: claim.status === "published" ? "published" : "pending",
      replay: true,
    };
  }
  const claimId = claim.claim.id;
  const publicationId = publication.id;
  const target = publication.target;
  const candidateDigest = publication.candidate.digest;
  const definitionJson = claim.candidateDefinitionJson;
  let claimClosed = false;

  async function advance(step: Step, stepSignal = signal) {
    const { data, error, status } = await scope.client
      .rpc("advance_factory_improvement_publication", {
        ...factoryArguments(scope),
        p_publication_id: publicationId,
        p_claim_id: claimId,
        p_action: step.action,
        p_values: step.values,
      })
      .abortSignal(stepSignal);
    if (error) throw status === 0 ? new PublicationError("PT502") : error;
    const advanced = publicationInScope(factoryImprovementPublicationSchema.parse(data), scope);
    if (advanced.id !== publicationId) throw new PublicationError("PT409");
    publication = advanced;
  }

  async function resetCreate() {
    await advance({ action: "reset_create", values: {} }, AbortSignal.timeout(5_000));
    claimClosed = true;
  }

  try {
    const token = await (dependencies.getToken
      ? dependencies.getToken(publication)
      : mintSandboxRepositoryToken({
          installationId: target.installationId,
          repositoryId: target.repositoryNumericId,
          repositoryFullName: target.repositoryFullName,
          purpose: publication.creationArmed ? "pull-request-read" : "execution",
          signal,
        }));
    signal.throwIfAborted();
    const git = createImprovementPublicationGitHub({
      target,
      token,
      fetcher: dependencies.fetcher,
    });
    const pull = createCanonicalPrApi({
      repositoryFullName: target.repositoryFullName,
      repositoryNumericId: target.repositoryNumericId,
      branchName: target.headBranch,
      baseBranch: target.baseBranch,
      token,
      signal,
      fetcher: dependencies.fetcher,
    });

    async function verifyAndRecord(number: number, replay: boolean): Promise<PublicationResult> {
      const { baseCommitSha, baseTreeSha, headCommitSha, headTreeSha } = publication;
      if (!baseCommitSha || !baseTreeSha || !headCommitSha || !headTreeSha) {
        throw new PublicationError("PT409");
      }
      const canonical = await git.verifyPullRequest({
        pullNumber: number,
        baseCommitSha,
        headCommitSha,
        signal,
      });
      await git.verifyHead({
        base: {
          commitSha: baseCommitSha,
          treeSha: baseTreeSha,
          fileSha256: publication.base.digest,
        },
        head: { commitSha: headCommitSha, treeSha: headTreeSha },
        candidateDigest,
        signal,
        requireRef: canonical.state === "open",
      });
      await advance({
        action: "record_pr",
        values: {
          pullNumber: canonical.number,
          pullUrl: `https://github.com/${target.repositoryFullName}/pull/${canonical.number}`,
          pullState: canonical.state === "open" && canonical.draft ? "draft" : canonical.state,
        },
      });
      return { publication, state: "published", replay };
    }

    if (publication.creationArmed) {
      const existing = await pull.find();
      return existing
        ? await verifyAndRecord(existing.number, true)
        : { publication, state: "pending", replay: true };
    }
    if (
      definitionJson === null ||
      !readVerifiedFactoryDefinition(definitionJson, candidateDigest)
    ) {
      throw new PublicationError("PT409");
    }

    async function readMatchingBase() {
      const base = await git.readBase(signal);
      if (
        base.fileSha256 !== publication.base.digest ||
        target.baseBranch === base.defaultBranch ||
        (publication.baseCommitSha !== null &&
          (base.commitSha !== publication.baseCommitSha ||
            base.treeSha !== publication.baseTreeSha))
      )
        throw new PublicationError("PT409");
      return base;
    }

    const base = await readMatchingBase();
    if (!publication.baseCommitSha) {
      await advance({
        action: "freeze_base",
        values: { baseCommitSha: base.commitSha, baseTreeSha: base.treeSha },
      });
    }
    let headCommitSha = publication.headCommitSha;
    let headTreeSha = publication.headTreeSha;
    if (!headCommitSha || !headTreeSha) {
      const prepared = await git.prepareHead({
        base,
        definitionJson,
        candidateDigest,
        message: `Wallie factory improvement ${scope.proposalRevisionId}`,
        committedAt: publication.createdAt,
        signal,
      });
      await advance({
        action: "pin_head",
        values: { headCommitSha: prepared.commitSha, headTreeSha: prepared.treeSha },
      });
      headCommitSha = prepared.commitSha;
      headTreeSha = prepared.treeSha;
    }
    const head = { commitSha: headCommitSha, treeSha: headTreeSha };
    await advance({ action: "authorize_head", values: {} });
    await git.ensureHeadRef({ head, signal });
    await git.verifyHead({ base, head, candidateDigest, signal });
    if (await pull.find()) throw new PublicationError("PT409");
    await readMatchingBase();
    try {
      await advance({ action: "arm_create", values: {} });
    } catch (error) {
      // The arm may have committed, but no GitHub create has started.
      await resetCreate().catch(() => undefined);
      throw error;
    }

    let created: CanonicalPullRequest;
    try {
      created = await pull.create({
        title: `Wallie factory improvement ${scope.proposalRevisionId}`,
        body: pullRequestBody(publication),
        draft: true,
      });
    } catch (error) {
      const retryCreationSafe = error instanceof CanonicalPrApiError && error.retryCreationSafe;
      let found: CanonicalPullRequest | null;
      try {
        found = await pull.find();
      } catch (reconcileError) {
        if (!retryCreationSafe) throw reconcileError;
        await resetCreate();
        throw error;
      }
      if (found) return await verifyAndRecord(found.number, true);
      if (!retryCreationSafe) {
        return { publication, state: "pending", replay: true };
      }
      await resetCreate();
      throw error;
    }
    return await verifyAndRecord(created.number, false);
  } catch (error) {
    throw publicationFailure(error);
  } finally {
    if (!claimClosed && !publication.pullRequest) {
      // A fresh, bounded signal releases the lease after a disconnected caller.
      await advance({ action: "release", values: {} }, AbortSignal.timeout(5_000)).catch(
        () => undefined,
      );
    }
  }
}
