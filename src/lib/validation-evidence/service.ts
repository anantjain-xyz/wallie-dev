import "server-only";

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { deliveryRequirementsSchema } from "@/lib/delivery-policy/contracts";
import {
  AttemptHandoffError,
  handoffSignal,
  safeDatabaseErrorCode,
  safeDiagnosticErrorName,
  untilAbort,
  VALIDATION_IO_MS,
  ValidationDiagnosticError,
  type AttemptTimings,
  type ValidationIncompleteDiagnostic,
  type ValidationIncompleteStage,
} from "@/lib/pipeline/attempt-handoff";
import type { Database, Json } from "@/lib/supabase/database.types";
import { uploadWorkspaceObject } from "@/lib/workspaces/resource-operations";
import type { BrowserScreenshotRuntime, BrowserVideoRuntime } from "./browser-contract";
import { recordBrowserVerification } from "./browser-service";
import type { captureValidationEvidence } from "./capture";
import { VALIDATION_EVIDENCE_BUCKET, type ValidationPlan } from "./contracts";
import { pinValidationPlan } from "./plan";
import { visualProofPath } from "./visual-proof-assets";

export { VALIDATION_EVIDENCE_BUCKET } from "./contracts";
type CapturedEvidence = Awaited<ReturnType<typeof captureValidationEvidence>>;
type AdminClient = SupabaseClient<Database>;

export type ValidationProfile = { requiredEvidence: readonly string[] };

export async function loadValidationProfile(
  admin: AdminClient,
  workspaceId: string,
  pipelineId: string,
  pinnedRevisionId?: string | null,
  signal?: AbortSignal,
): Promise<ValidationProfile | null> {
  let revisionId = pinnedRevisionId;
  if (revisionId === undefined) {
    const query = admin
      .from("delivery_policies")
      .select("current_revision_id")
      .eq("workspace_id", workspaceId)
      .eq("pipeline_id", pipelineId);
    const { data: policy, error } = await (
      signal ? query.abortSignal(signal) : query
    ).maybeSingle();
    signal?.throwIfAborted();
    if (error) throw new Error("Validation policy is unavailable.");
    revisionId = policy?.current_revision_id ?? null;
  }
  if (!revisionId) return { requiredEvidence: [] };
  const query = admin
    .from("delivery_policy_revisions")
    .select("requirements")
    .eq("id", revisionId)
    .eq("workspace_id", workspaceId)
    .eq("pipeline_id", pipelineId);
  const { data: revision, error: revisionError } = await (
    signal ? query.abortSignal(signal) : query
  ).single();
  signal?.throwIfAborted();
  if (revisionError || !revision) throw new Error("Validation policy is unavailable.");
  const requirements = deliveryRequirementsSchema.safeParse(revision.requirements);
  if (!requirements.success) throw new Error("Validation policy is unsupported.");
  return requirements.data.deliveryMode === "code"
    ? { requiredEvidence: requirements.data.requiredEvidence }
    : null;
}

export async function shouldCaptureValidationEvidence(
  ...input: Parameters<typeof loadValidationProfile>
): Promise<boolean> {
  return (await loadValidationProfile(...input)) !== null;
}

const EVIDENCE_UPLOAD_CONCURRENCY = 4;

/** Keeps the results that are not null, in input order whatever order uploads finish in. */
async function uploadInOrder<Item, Manifest>(
  items: readonly Item[],
  upload: (item: Item) => Promise<Manifest | null>,
): Promise<Manifest[]> {
  const results: Array<Manifest | null> = items.map(() => null);
  let next = 0;
  const drain = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await upload(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(EVIDENCE_UPLOAD_CONCURRENCY, items.length) }, drain),
  );
  return results.filter((result) => result !== null);
}

/** Persist only already-redacted bytes. Storage identity is a path+digest, never a signed URL. */
export async function persistValidationEvidence(input: {
  admin: AdminClient;
  workspaceId: string;
  runId: string;
  evidence: CapturedEvidence;
  signal?: AbortSignal;
  finalizationDeadlineMs?: number;
}) {
  const { admin, evidence, runId, workspaceId, signal, finalizationDeadlineMs } = input;
  const manifests: Array<{
    id: string;
    key: string;
    kind: string;
    required: boolean;
    storagePath: string;
    sha256: string;
    contentType: string;
    sizeBytes: number;
  }> = [];
  const visualProofManifests: Array<{
    id: string;
    evidenceKey: string;
    label: string;
    required: boolean;
    storagePath: string;
    sha256: string;
    contentType: string;
    sizeBytes: number;
    widthPx: number;
    heightPx: number;
  }> = [];
  async function uploadAssets(
    assets: CapturedEvidence["assets"],
    uploadSignal: AbortSignal | undefined,
  ) {
    const uploaded = await uploadInOrder(assets, async (asset) => {
      signal?.throwIfAborted();
      if (uploadSignal?.aborted) return null;
      const storagePath = `${workspaceId}/${runId}/${asset.id}`;
      try {
        const { error } = await untilAbort(
          () =>
            uploadWorkspaceObject(admin, {
              bucket: VALIDATION_EVIDENCE_BUCKET,
              bytes: asset.bytes,
              contentType: asset.contentType,
              path: storagePath,
              workspaceId,
              signal: uploadSignal,
            }),
          uploadSignal,
        );
        if (error) throw new Error("Upload unavailable.");
      } catch {
        signal?.throwIfAborted();
        return null;
      }
      return {
        id: asset.id,
        key: asset.key,
        kind: asset.kind,
        required: asset.required,
        storagePath,
        sha256: createHash("sha256").update(asset.bytes).digest("hex"),
        contentType: asset.contentType,
        sizeBytes: asset.bytes.length,
      };
    });
    manifests.push(...uploaded);
  }
  async function uploadVisualProofs(
    proofs: CapturedEvidence["visualProofs"],
    uploadSignal: AbortSignal | undefined,
  ) {
    const uploaded = await uploadInOrder(proofs, async (proof) => {
      signal?.throwIfAborted();
      if (uploadSignal?.aborted) return null;
      const storagePath = visualProofPath(workspaceId, runId, proof.id);
      try {
        const { error } = await untilAbort(
          () =>
            uploadWorkspaceObject(admin, {
              bucket: VALIDATION_EVIDENCE_BUCKET,
              bytes: proof.bytes,
              contentType: "image/png",
              path: storagePath,
              workspaceId,
              signal: uploadSignal,
            }),
          uploadSignal,
        );
        if (error) throw new Error("Upload unavailable.");
      } catch {
        signal?.throwIfAborted();
        return null;
      }
      return {
        id: proof.id,
        evidenceKey: proof.key,
        label: proof.label,
        required: proof.required,
        storagePath,
        sha256: createHash("sha256").update(proof.bytes).digest("hex"),
        contentType: "image/png",
        sizeBytes: proof.bytes.length,
        widthPx: proof.width,
        heightPx: proof.height,
      };
    });
    visualProofManifests.push(...uploaded);
  }
  if (finalizationDeadlineMs === undefined) {
    await uploadAssets(evidence.assets, signal);
    await uploadVisualProofs(evidence.visualProofs, signal);
  } else {
    await uploadAssets(
      evidence.assets.filter((asset) => asset.required),
      signal,
    );
    await uploadVisualProofs(
      evidence.visualProofs.filter((proof) => proof.required),
      signal,
    );
    const now = Date.now();
    using optional = handoffSignal(
      now + Math.min(5_000, Math.floor((finalizationDeadlineMs - now) / 10)),
      signal,
      new AttemptHandoffError("finalization_timeout"),
    );
    await uploadAssets(
      evidence.assets.filter((asset) => !asset.required),
      optional.signal,
    );
    await uploadVisualProofs(
      evidence.visualProofs.filter((proof) => !proof.required),
      optional.signal,
    );
  }
  const missing = new Set(
    evidence.assets
      .filter((asset) => asset.required && !manifests.some((entry) => entry.id === asset.id))
      .map((asset) => asset.key),
  );
  // Required screenshots are not text report keys, so fold each one that was
  // captured but not retained into its producing command's receipt.
  const missingVisualProofs = evidence.visualProofs.filter(
    (proof) => proof.required && !visualProofManifests.some((entry) => entry.id === proof.id),
  );
  const records = evidence.records.map((record) => {
    const missingRequiredReports = [
      ...new Set([
        ...record.missingRequiredReports,
        ...record.reportKeys.filter((key) => missing.has(key)),
        ...missingVisualProofs
          .filter((proof) => proof.commandKey === record.key)
          .map((proof) => proof.key),
      ]),
    ];
    return {
      ...record,
      missingRequiredReports,
      status:
        record.status === "passed" && missingRequiredReports.length ? "failed" : record.status,
    };
  });
  signal?.throwIfAborted();
  // One transaction: receipts are never retained without the proof manifest.
  const request = admin.rpc("record_session_validation_evidence_with_visual_proofs", {
    p_run_id: runId,
    p_commit_sha: evidence.commitSha,
    p_validation_tree_sha: evidence.treeSha,
    p_records: records as unknown as Json,
    p_assets: manifests as unknown as Json,
    p_visual_proofs: visualProofManifests as unknown as Json,
  });
  const { error } = await untilAbort(
    () => (signal ? request.abortSignal(signal) : request),
    signal,
  );
  if (error) {
    const errorCode = safeDatabaseErrorCode(error);
    throw new ValidationDiagnosticError("Validation evidence could not be recorded.", {
      stage: "persist",
      failure: "evidence_persist_failed",
      ...(errorCode ? { errorCode } : {}),
    });
  }
  return missing.size === 0 && missingVisualProofs.length === 0;
}

type ValidationHandoff = {
  profile: ValidationProfile;
  requireEvidenceOnUnchanged: boolean;
  deadlineMs: number;
  finalizationDeadlineMs: number;
  signal: AbortSignal;
  timings: AttemptTimings;
  beginFinalization: (outcome?: "completed" | "failed") => Promise<void>;
};

/**
 * Check what can be known before any command runs: required keys are planned
 * and required media has a runtime. Declared timeouts are upper bounds, so
 * their sum is never an admission test; execution enforces the window instead.
 */
export function admitValidationPlan(input: {
  plan: ValidationPlan;
  profile: ValidationProfile;
  mediaAvailable: (kind: "screenshot" | "video") => boolean;
}): ReadonlySet<string> {
  const { plan, profile, mediaAvailable } = input;
  const commandKeys = new Set(plan.commands.map(({ key }) => key));
  const media =
    plan.version === 2
      ? plan.browser.flatMap(({ key, evidence }) =>
          evidence.map(({ kind, required }) => ({
            key: `browser:${kind}:${key}`,
            kind,
            required,
          })),
        )
      : [];
  const mediaKeys = new Set(media.map(({ key }) => key));
  const required = new Set([
    ...profile.requiredEvidence,
    ...media.filter(({ required }) => required).map(({ key }) => key),
  ]);
  if (
    profile.requiredEvidence.some((key) =>
      key.startsWith("browser:") ? !mediaKeys.has(key) : !commandKeys.has(key),
    )
  )
    throw new AttemptHandoffError("validation_incomplete", {
      stage: "admit",
      failure: "missing_required_evidence",
    });
  if (media.some(({ key, kind }) => required.has(key) && !mediaAvailable(kind)))
    throw new AttemptHandoffError("validation_unavailable");
  return required;
}

function logValidationIncomplete(runId: string, diagnostic?: ValidationIncompleteDiagnostic): void {
  console.warn("Validation handoff incomplete.", { runId, ...(diagnostic ?? {}) });
}

export async function validateCheckpoint(input: {
  admin: AdminClient;
  workspaceId: string;
  pipelineId: string;
  pinnedDeliveryPolicyRevisionId?: string | null;
  approvedToolIds?: readonly string[];
  browserRuntime?: BrowserScreenshotRuntime;
  browserVideoRuntime?: BrowserVideoRuntime;
  runId: string;
  sandbox: import("@/lib/sandbox/types").SandboxHandle;
  checkpoint: import("@/lib/pipeline/source-checkpoint").SourceCheckpoint;
  secrets: string[];
  /** Private workspace-secret environment file for the validation commands. */
  runEnvironmentPath?: string;
  scopedCredential?: true;
  signal?: AbortSignal;
  handoff?: ValidationHandoff;
}) {
  const { captureValidationEvidence, readValidationIdentity } = await import("./capture");
  const { captureSourceCheckpoint } = await import("@/lib/pipeline/source-checkpoint");
  let evidence: CapturedEvidence | null = null;
  let requiredCheckFailed = false;
  let browser: {
    identity: import("./browser-contract").BrowserRunIdentity;
    plan: import("./browser-contract").BrowserVerificationPlan;
  } | null = null;
  const handoff = input.handoff;
  const validationSignal = handoff?.signal ?? input.signal;
  let validationStage: ValidationIncompleteStage = "plan";
  try {
    if (
      !handoff &&
      !(await shouldCaptureValidationEvidence(
        input.admin,
        input.workspaceId,
        input.pipelineId,
        input.pinnedDeliveryPolicyRevisionId,
      ))
    )
      return input.checkpoint;
    using admission = handoff
      ? handoffSignal(
          Math.min(handoff.deadlineMs, Date.now() + 3 * VALIDATION_IO_MS),
          validationSignal,
          new AttemptHandoffError("validation_timeout"),
        )
      : undefined;
    const pinSignal = admission?.signal ?? validationSignal;
    const pinned = await untilAbort(
      () =>
        pinValidationPlan({
          ...input,
          commitSha: input.checkpoint.headSha,
          signal: pinSignal,
        }),
      pinSignal,
    );
    admission?.check();
    admission?.[Symbol.dispose]();
    if ("browserIdentity" in pinned && pinned.plan.browser.length) {
      browser = { identity: pinned.browserIdentity, plan: pinned.plan.browser };
    }
    const proseOnly =
      input.checkpoint.kind === "unchanged" &&
      !pinned.plan.commands.length &&
      !browser &&
      !handoff?.requireEvidenceOnUnchanged;
    const mediaAvailable = (kind: "screenshot" | "video") => {
      const runtime = kind === "screenshot" ? input.browserRuntime : input.browserVideoRuntime;
      return (
        runtime !== undefined && (input.approvedToolIds?.includes(runtime.approvalScopeId) ?? false)
      );
    };
    validationStage = "admit";
    const required =
      handoff &&
      admitValidationPlan({
        plan: pinned.plan,
        profile: proseOnly ? { requiredEvidence: [] } : handoff.profile,
        mediaAvailable,
      });
    if (!handoff || pinned.plan.commands.length) {
      validationStage = "commands";
      evidence = await captureValidationEvidence({
        sandbox: input.sandbox,
        commitSha: input.checkpoint.headSha,
        plan: pinned.plan,
        secrets: input.secrets,
        ...(input.runEnvironmentPath ? { runEnvironmentPath: input.runEnvironmentPath } : {}),
        signal: validationSignal,
        ...(handoff
          ? {
              handoff: {
                timings: handoff.timings,
                expectedTreeSha: pinned.treeSha,
                deadlineMs: handoff.deadlineMs,
              },
            }
          : {}),
      });
      if (required) {
        if (evidence.records.length !== pinned.plan.commands.length) {
          throw new AttemptHandoffError("validation_incomplete", {
            stage: "commands",
            failure: "command_count_mismatch",
          });
        }
        if (evidence.records.some((record) => record.status === "stale")) {
          throw new AttemptHandoffError("validation_incomplete", {
            stage: "commands",
            failure: "checkpoint_changed",
          });
        }
        if (evidence.records.some((record) => record.status === "error")) {
          throw new AttemptHandoffError("validation_incomplete", {
            stage: "commands",
            failure: "command_execution_error",
          });
        }
        requiredCheckFailed = evidence.records.some(
          (record) =>
            record.missingRequiredReports.length > 0 ||
            (required.has(record.key) && record.status !== "passed"),
        );
      }
    }
    if (handoff && browser && !requiredCheckFailed) {
      validationStage = "browser";
      const identity = await readValidationIdentity(
        input.sandbox,
        validationSignal,
        VALIDATION_IO_MS,
      );
      if (
        !identity.clean ||
        identity.commitSha !== browser.identity.commitSha ||
        identity.treeSha !== browser.identity.treeSha
      ) {
        throw new AttemptHandoffError("validation_incomplete", {
          stage: "browser",
          failure: !identity.clean ? "checkpoint_dirty" : "checkpoint_changed",
        });
      }
      await recordBrowserVerification({
        ...input,
        ...browser,
        sourceMatches: true,
        runtime: input.browserRuntime,
        videoRuntime: input.browserVideoRuntime,
        signal: validationSignal,
        timings: handoff.timings,
        required,
      });
      browser = null;
    }
  } catch (error) {
    if (handoff) {
      validationSignal?.throwIfAborted();
      if (
        error instanceof AttemptHandoffError ||
        (error instanceof Error && error.name === "ExecutionOwnershipLostError")
      ) {
        if (error instanceof AttemptHandoffError && error.code === "validation_incomplete") {
          logValidationIncomplete(input.runId, error.diagnostic);
        }
        throw error;
      }
      const errorName = safeDiagnosticErrorName(error);
      const diagnostic: ValidationIncompleteDiagnostic =
        error instanceof ValidationDiagnosticError
          ? error.diagnostic
          : {
              stage: validationStage,
              failure: "unexpected",
              ...(errorName ? { errorName } : {}),
            };
      logValidationIncomplete(input.runId, diagnostic);
      throw new AttemptHandoffError("validation_incomplete", diagnostic);
    }
    input.signal?.throwIfAborted();
    // No receipt is a nonpassing result. Agent markdown cannot replace it.
    // Provider failures may contain secrets, so never log their text.
  }
  validationSignal?.throwIfAborted();
  await handoff?.beginFinalization(requiredCheckFailed ? "failed" : "completed");
  input.signal?.throwIfAborted();
  if (handoff && !evidence) return input.checkpoint;
  const checkpoint = await untilAbort(
    () =>
      captureSourceCheckpoint({
        sandbox: input.sandbox,
        baseSha: input.checkpoint.baseSha,
        sensitiveValues: input.secrets,
        scopedCredential: input.scopedCredential,
        signal: input.signal,
      }),
    input.signal,
  );
  if (evidence) {
    if (checkpoint.headSha !== evidence.commitSha) {
      if (handoff) {
        const diagnostic: ValidationIncompleteDiagnostic = {
          stage: "final_checkpoint",
          failure: "checkpoint_changed",
        };
        logValidationIncomplete(input.runId, diagnostic);
        throw new AttemptHandoffError("validation_incomplete", diagnostic);
      }
      // The validation command edited files; the final retained code is different.
      // Mark every earlier receipt stale even if a command reported exit zero.
      evidence.records = evidence.records.map((record) => ({ ...record, status: "stale" }));
      evidence.commitSha = checkpoint.headSha;
      evidence.visualProofs = [];
      try {
        const process = await input.sandbox.exec("git", ["rev-parse", "--verify", "HEAD^{tree}"], {
          env: { GIT_NO_REPLACE_OBJECTS: "1" },
          signal: input.signal,
        });
        const [output, code] = await Promise.all([process.output(), process.exitCode]);
        input.signal?.throwIfAborted();
        if (code === 0 && /^[a-f0-9]{40}$/.test(output.stdout.trim())) {
          evidence.treeSha = output.stdout.trim();
        } else {
          evidence = null;
        }
      } catch {
        input.signal?.throwIfAborted();
        // This identity probe is optional evidence work. The captured source
        // must still reach prepareSourceDelivery when its transport fails.
        evidence = null;
      }
    }
    try {
      if (evidence) {
        const allReportsPersisted = await persistValidationEvidence({
          ...input,
          evidence,
          finalizationDeadlineMs: handoff?.finalizationDeadlineMs,
        });
        if (handoff && !allReportsPersisted) requiredCheckFailed = true;
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      if (handoff) {
        if (error instanceof AttemptHandoffError) throw error;
        const errorName = safeDiagnosticErrorName(error);
        const diagnostic: ValidationIncompleteDiagnostic =
          error instanceof ValidationDiagnosticError
            ? error.diagnostic
            : {
                stage: "persist",
                failure: "unexpected",
                ...(errorName ? { errorName } : {}),
              };
        logValidationIncomplete(input.runId, diagnostic);
        throw new AttemptHandoffError("validation_incomplete", diagnostic);
      }
      // Evidence outages must not discard durable source work. Readiness needs
      // an immutable receipt and therefore cannot pass when this write is absent.
    }
  }
  if (requiredCheckFailed) throw new AttemptHandoffError("validation_failed");
  if (browser) {
    try {
      let sourceMatches = checkpoint.headSha === browser.identity.commitSha;
      if (sourceMatches && (input.browserRuntime || input.browserVideoRuntime)) {
        try {
          const identity = await readValidationIdentity(input.sandbox, input.signal);
          sourceMatches =
            identity.clean &&
            identity.commitSha === browser.identity.commitSha &&
            identity.treeSha === browser.identity.treeSha;
        } catch {
          input.signal?.throwIfAborted();
          sourceMatches = false;
        }
      }
      await recordBrowserVerification({
        admin: input.admin,
        workspaceId: input.workspaceId,
        ...browser,
        sourceMatches,
        runtime: input.browserRuntime,
        videoRuntime: input.browserVideoRuntime,
        approvedToolIds: input.approvedToolIds,
        signal: input.signal,
      });
    } catch {
      input.signal?.throwIfAborted();
      // Source publication and command evidence do not depend on browser I/O.
    }
  }
  return checkpoint;
}
