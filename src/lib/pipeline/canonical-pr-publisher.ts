import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";
import { CanonicalPrApiError, createCanonicalPrApi } from "./canonical-pr-api";
import { fitManagedPrBody, renderCanonicalPrBody } from "./canonical-pr-body";
import { CanonicalRefConflictError, promoteCanonicalRefsWithWorkspace } from "./canonical-pr-git";
import { loadCanonicalPrBodyInput } from "./canonical-pr-summary";
import { resolveSourceDeliveryRepository } from "./source-delivery";
import { withSourceGitSandbox } from "./source-delivery-sandbox";
import { maybeAutoApprovePlanStage } from "./auto-approve-plan";
import { redactedLogError } from "@/lib/worker/log-error";

type Admin = SupabaseClient<Database>;
type Operation = Tables<"session_pr_operations">;
type Epoch = Tables<"session_pr_epochs">;

/** How long a drain keeps working after its abort to give back an unused creation arm. */
const CREATION_RELEASE_TIMEOUT_MS = 5_000;

/** Immutable operations survive response loss; only a live claim may acknowledge one. */
export async function publishCanonicalPullRequest(
  admin: Admin,
  operation: Operation,
  epoch: Epoch,
  signal: AbortSignal,
  /** `armed` is set before the one creation attempt is reserved, for the drain's cleanup. */
  creation: { armed: boolean } = { armed: false },
) {
  const assertClaim = async () => {
    signal.throwIfAborted();
    const { data, error } = await admin
      .rpc("assert_session_pr_sync_claim", {
        p_operation_id: operation.id,
        p_claim_id: operation.claim_id!,
      })
      .abortSignal(signal);
    signal.throwIfAborted();
    if (error || data !== true) throw new Error("Canonical PR claim expired.");
  };
  await assertClaim();
  if (
    epoch.id !== operation.epoch_id ||
    epoch.session_id !== operation.session_id ||
    epoch.workspace_id !== operation.workspace_id
  )
    throw new Error("Canonical PR scope does not match its operation.");
  if (epoch.pr_state === "closed" || epoch.pr_state === "merged")
    throw new Error("Canonical PR requires an explicit successor.");
  const repository = await resolveSourceDeliveryRepository(admin, epoch, signal);
  if (repository.repositoryNumericId !== epoch.github_repository_id)
    throw new Error("Canonical PR repository identity changed.");
  // The epoch keeps the name it was created with; GitHub is called by the current one.
  const repositoryFullName = repository.delivery.repository_full_name;
  const api = createCanonicalPrApi({
    repositoryFullName,
    repositoryNumericId: epoch.github_repository_id,
    branchName: epoch.branch_name,
    baseBranch: epoch.base_branch,
    token: repository.token,
    signal,
  });
  // Pinned identities are GET-only: a deleted/inaccessible PR never permits a replacement.
  let pr = epoch.pr_number ? await api.get(epoch.pr_number) : await api.find();
  const finish = async (headSha: string | null, fenceSha: string | null) => {
    if (!pr) throw new Error("Canonical pull request has not been observed.");
    await assertClaim();
    const { data: observationId, error: observationError } = await admin
      .rpc("begin_session_pr_sync_observation", {
        p_operation_id: operation.id,
        p_claim_id: operation.claim_id!,
        p_pr_number: pr.number,
        p_pr_url: pr.url,
      })
      .abortSignal(signal);
    signal.throwIfAborted();
    if (observationError || !observationId)
      throw new Error("Canonical PR observation could not be reserved.");
    const prior = pr;
    const current = await api.get(pr.number);
    const merge =
      Date.parse(current.updatedAt) >= Date.parse(prior.updatedAt) ? current.merge : undefined;
    // Once terminal state has been observed, external reopening does not grant
    // this epoch permission to publish again. A fresh merge can settle it.
    pr = prior.state === "open" || merge ? current : prior;
    await assertClaim();
    const receipt = {
      p_operation_id: operation.id,
      p_claim_id: operation.claim_id!,
      p_observed_head_sha: headSha!,
      p_observed_fence_sha: fenceSha!,
      p_pr_number: pr.number,
      p_pr_url: pr.url,
      p_pr_state: pr.state,
      p_is_draft: pr.draft,
      p_pr_head_sha: pr.headSha!,
      p_pr_updated_at: pr.updatedAt,
      p_observation_id: observationId,
    };
    const completion = merge
      ? admin.rpc("finish_session_pr_sync_with_merge", {
          ...receipt,
          p_merged_at: merge.mergedAt,
          p_merge_commit_sha: merge.mergeCommitSha,
          p_merge_source_head_sha: merge.sourceHeadSha,
        })
      : admin.rpc("finish_session_pr_sync", receipt);
    const { data, error } = await completion.abortSignal(signal);
    if (error || !data) throw new Error("Canonical PR receipt could not be accepted.");
  };
  if (pr && pr.state !== "open") {
    await finish(null, null);
    return;
  }
  const remote = await withSourceGitSandbox(
    signal,
    { admin, workspaceId: operation.workspace_id, runId: operation.checkpoint_run_id },
    (dependencies) =>
      promoteCanonicalRefsWithWorkspace(
        {
          operationId: operation.id,
          desiredSha: operation.desired_sha,
          sourceRef: operation.source_ref,
          branchName: epoch.branch_name,
          fenceRef: epoch.fence_branch.startsWith("refs/")
            ? epoch.fence_branch
            : `refs/heads/${epoch.fence_branch}`,
          expectedHeadSha: operation.expected_head_sha,
          expectedFenceSha: operation.expected_fence_sha,
          desiredFenceSha: operation.desired_fence_sha,
          remoteUrl: `https://github.com/${repositoryFullName}.git`,
          token: repository.token,
          signal,
          beforePush: async () => {
            await assertClaim();
            // Close/merge cannot be atomic with a Git transaction. Check immediately
            // before it, then re-observe afterward; a raced closure is never success.
            if (pr) {
              pr = await api.get(pr.number);
              if (pr.state !== "open") {
                await finish(null, null);
                throw new Error("Canonical PR became terminal.");
              }
            }
          },
        },
        dependencies,
      ),
  );
  await assertClaim();
  if (!pr) pr = await api.find();
  const managedInput = await loadCanonicalPrBodyInput(admin, operation, signal);
  if (!pr) {
    // Resolve every record the body needs before `arm_session_pr_creation`, so
    // a transient read failure never consumes the one authorized POST attempt.
    if (!managedInput) throw new Error("Canonical PR review body is unavailable.");
    const { data: session, error: sessionError } = await admin
      .from("sessions")
      .select("title")
      .eq("id", operation.session_id)
      .eq("workspace_id", operation.workspace_id)
      .abortSignal(signal)
      .single();
    if (sessionError || !session) throw new Error("Canonical PR session is unavailable.");
    const body = renderCanonicalPrBody(managedInput);
    signal.throwIfAborted();
    creation.armed = true;
    const { data: armed, error } = await admin
      .rpc("arm_session_pr_creation", {
        p_epoch_id: epoch.id,
        p_operation_id: operation.id,
        p_claim_id: operation.claim_id!,
      })
      .abortSignal(signal);
    if (error) {
      if (epoch.create_attempted) throw new Error("Canonical PR creation could not be authorized.");
      // The arm may have committed without its response. No earlier claim had
      // armed this epoch and this one sent no POST, so it is safe to release.
      throw new CanonicalPrApiError("pr_creation_rejected", { retryCreationSafe: true });
    }
    if (!armed) {
      // An earlier POST may still have committed. Recovery observes all states;
      // it never repeats an uncertain write or silently creates a successor.
      throw new CanonicalPrApiError("pr_creation_uncertain");
    }
    // The claim can lose its authority while the arming response is in flight.
    // Nothing was sent yet, so a failed check gives the attempt back.
    try {
      await assertClaim();
    } catch {
      throw new CanonicalPrApiError("pr_creation_rejected", { retryCreationSafe: true });
    }
    try {
      pr = await api.create({ title: session.title.slice(0, 256), body });
    } catch (error) {
      // A failed response is not proof that POST failed. Find closed PRs too.
      try {
        pr = await api.find();
      } catch {
        // A failed recovery GET must not erase definitive non-creation proof
        // from the POST response. The next claim still reconciles before POST.
        throw error;
      }
      if (!pr) throw error;
    }
  } else if (managedInput) {
    // Best-effort refresh of the managed block. The PR already exists and its
    // refs are promoted, so a failure here never fails publication. Re-read the
    // body right before writing: promotion can take minutes, and merging into a
    // stale copy would overwrite a reviewer's concurrent edit.
    await assertClaim();
    const number = pr.number;
    try {
      const latest = await api.get(number);
      // A terminal PR is left alone; the final observation below records it.
      if (latest.state === "open") {
        // Render into the room the preserved description leaves; never
        // shorten human text, and skip the refresh when nothing fits.
        const nextBody = fitManagedPrBody(latest.body, managedInput);
        if (nextBody === null) {
          console.warn("Canonical PR body has no room for the managed summary.", {
            operationId: operation.id,
          });
        } else if (nextBody !== latest.body) {
          pr = await api.updateBody(number, nextBody);
        }
      }
    } catch (error) {
      if (error instanceof CanonicalPrApiError && error.code === "pr_request_aborted")
        signal.throwIfAborted();
      console.warn("Canonical PR body update failed.", { operationId: operation.id });
    }
  }
  // Reserve a shared observation token BEFORE the authoritative final GET.
  await finish(remote.headSha, remote.fenceSha);
}

function creationReleaseDeadline() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CREATION_RELEASE_TIMEOUT_MS);
  const aborted = new Promise<never>((_, reject) =>
    controller.signal.addEventListener(
      "abort",
      () => reject(new Error("Canonical PR creation release timed out.")),
      { once: true },
    ),
  );
  aborted.catch(() => undefined);
  return { signal: controller.signal, aborted, clear: () => clearTimeout(timer) };
}

/** Maintenance retries the durable obligation independently of artifact review. */
export async function drainCanonicalPullRequests(
  admin: Admin,
  options: { limit?: number; timeoutMs?: number; sessionId?: string; signal?: AbortSignal } = {},
) {
  const result = { processed: 0, failed: 0 };
  // A batch drain enforces the bounded fallback even for rows in backoff.
  if (!options.sessionId && !options.signal?.aborted) {
    // The sweep is best-effort and must never delay the claim loop behind a
    // stalled RPC. Bound it with its own deadline even when no caller signal
    // is supplied, and race the abort signal in case the transport ignores it.
    const sweep = new AbortController();
    const sweepSignal = options.signal
      ? AbortSignal.any([sweep.signal, options.signal])
      : sweep.signal;
    const sweepTimeout = setTimeout(() => sweep.abort(), options.timeoutMs ?? 90_000);
    const sweepAborted = new Promise<never>((_, reject) => {
      const abort = () =>
        reject(sweepSignal.reason ?? new Error("Pending PR review sweep timed out."));
      sweepSignal.addEventListener("abort", abort, { once: true });
      if (sweepSignal.aborted) abort();
    });
    try {
      const { error } = await Promise.race([
        admin.rpc("release_expired_pending_pr_reviews").abortSignal(sweepSignal),
        sweepAborted,
      ]);
      if (error) throw error;
    } catch (error) {
      // The sweep is best-effort; a failure must not block the drain batch.
      console.warn("[canonical-pr] pending review sweep deferred", {
        rpc: "release_expired_pending_pr_reviews",
        error: redactedLogError(error),
      });
    } finally {
      clearTimeout(sweepTimeout);
    }
  }
  for (let index = 0; index < (options.limit ?? 3); index++) {
    const controller = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
    const aborted = new Promise<never>((_, reject) =>
      signal.addEventListener(
        "abort",
        () => reject(signal.reason ?? new Error("Canonical PR timed out.")),
        {
          once: true,
        },
      ),
    );
    let operation: Operation | null = null;
    const creation = { armed: false };
    let work: Promise<boolean> | undefined;
    try {
      work = (async () => {
        const { data: claim, error: claimError } = await admin
          .rpc("claim_session_pr_sync", {
            ...(options.sessionId ? { p_session_id: options.sessionId } : {}),
          })
          .abortSignal(signal);
        if (claimError) throw new Error("Canonical PR claim failed.");
        if (!claim) return false;
        const { data, error } = await admin
          .from("session_pr_operations")
          .select("*")
          .eq("claim_id", claim)
          .abortSignal(signal)
          .single();
        if (error || !data) throw new Error("Canonical PR operation is unavailable.");
        operation = data;
        const { data: epoch, error: epochError } = await admin
          .from("session_pr_epochs")
          .select("*")
          .eq("id", operation.epoch_id)
          .eq("workspace_id", operation.workspace_id)
          .eq("session_id", operation.session_id)
          .abortSignal(signal)
          .single();
        if (epochError || !epoch) throw new Error("Canonical PR epoch is unavailable.");
        await publishCanonicalPullRequest(admin, operation, epoch, signal, creation);
        return true;
      })();
      if (!(await Promise.race([work, aborted]))) break;
      result.processed++;
      const processedOperation = operation as Operation | null;
      if (processedOperation) {
        // The periodic plan auto-approval drain retries; the failure is only reported.
        await maybeAutoApprovePlanStage(admin, processedOperation.session_id).catch(
          (error: unknown) =>
            console.warn("[canonical-pr] plan auto-approval deferred", {
              operationId: processedOperation.id,
              sessionId: processedOperation.session_id,
              error: redactedLogError(error),
            }),
        );
      }
    } catch (cause) {
      result.failed++;
      const currentOperation = operation as Operation | null;
      let error: unknown = cause;
      let release: { signal: AbortSignal; aborted: Promise<never>; clear: () => void } | undefined;
      if (creation.armed) {
        // An aborted drain still has to learn whether the POST was sent: an arm
        // that sent nothing must be given back, or creation stops for good.
        release = creationReleaseDeadline();
        if (signal.aborted && work)
          error = await Promise.race([work.then(() => cause), release.aborted]).catch(
            (settled: unknown) => settled,
          );
      }
      const creationSafe = error instanceof CanonicalPrApiError && error.retryCreationSafe;
      if (currentOperation?.claim_id && (!signal.aborted || creationSafe)) {
        const conflict =
          error instanceof CanonicalRefConflictError ||
          (error instanceof CanonicalPrApiError &&
            ["pr_identity_conflict", "pr_multiple_matches"].includes(error.code));
        const bound = creationSafe && release ? release : { signal, aborted };
        const recorded = await Promise.race([
          admin
            .rpc("fail_session_pr_sync", {
              p_operation_id: currentOperation.id,
              p_claim_id: currentOperation.claim_id,
              p_error_code: conflict
                ? "external_ref_conflict"
                : creationSafe
                  ? "pr_creation_rejected"
                  : error instanceof CanonicalPrApiError
                    ? error.code
                    : "publication_failed",
              p_is_conflict: conflict,
              p_retry_creation_safe: creationSafe,
            })
            .abortSignal(bound.signal),
          bound.aborted,
        ]).catch((recordError: unknown) => ({ error: recordError }));
        // The operation then stays claimed until its lease expires.
        if (recorded.error)
          console.warn("[canonical-pr] failure not recorded", {
            rpc: "fail_session_pr_sync",
            operationId: currentOperation.id,
            error: redactedLogError(recorded.error),
          });
      }
      release?.clear();
      // Transport errors may contain authorization material: log identities only.
      console.warn("[canonical-pr] synchronization deferred", {
        operationId: currentOperation?.id,
      });
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
  return result;
}
