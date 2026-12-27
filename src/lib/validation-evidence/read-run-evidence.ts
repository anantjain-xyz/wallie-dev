import "server-only";

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json, Tables } from "@/lib/supabase/database.types";

import {
  BROWSER_VIDEO_ASSET_FIELDS,
  readPrivateBrowserScreenshot,
  readPrivateBrowserVideo,
} from "./browser-assets";
import {
  browserCaptureReceiptSchema,
  browserRunIdentitySchema,
  isBrowserEvidenceRequirement,
  type BrowserVerificationEvidence,
} from "./browser-contract";
import { validationPlanSchema, type ValidationEvidenceRecord } from "./contracts";
import {
  evaluateValidationEvidence,
  NO_RETAINED_VISUAL_PROOFS,
  type RetainedVisualProofs,
} from "./evaluate";
import { readPrivateValidationAsset } from "./private-asset";
import { readPrivateVisualProof, VISUAL_PROOF_FIELDS } from "./visual-proof-assets";

type AdminClient = SupabaseClient<Database>;

/** Stored OP-507 harness receipts are re-validated before any can support Ready. */
const storedEvidenceRecordSchema = z.object({
  key: z.string().min(1).max(200),
  command: z.string(),
  provenance: z.literal("harness"),
  status: z.enum(["passed", "failed", "stale", "error"]),
  exitCode: z.number().int().nullable(),
  startedAt: z.string(),
  completedAt: z.string(),
  commitSha: z.string().nullable(),
  treeSha: z.string().nullable(),
  finalCommitSha: z.string().nullable(),
  finalTreeSha: z.string().nullable(),
  reportKeys: z.array(z.string().max(200)),
  missingRequiredReports: z.array(z.string().max(200)),
});

export const storedEvidenceRecordsSchema = z.array(storedEvidenceRecordSchema).max(100);

export type StoredEvidenceRecord = z.infer<typeof storedEvidenceRecordSchema>;

const MAX_EVIDENCE_ASSETS = 100;
const ASSET_READ_CONCURRENCY = 4;
const ASSET_READ_TIMEOUT_MS = 5_000;
const storedEvidenceAssetManifestSchema = z
  .array(
    z.object({
      id: z.string(),
      key: z.string(),
      kind: z.enum(["report", "screenshot", "preview", "log"]),
      required: z.boolean(),
      storagePath: z.string(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      contentType: z.enum(["text/plain", "application/json"]),
      sizeBytes: z.number().int().nonnegative(),
    }),
  )
  .max(MAX_EVIDENCE_ASSETS);

/** Only the screenshot declarations are read; the plan was validated when frozen. */
const planScreenshotDeclarationsSchema = z.object({
  commands: z.array(
    z.object({
      key: z.string(),
      reports: z
        .array(z.object({ key: z.string(), kind: z.string(), required: z.boolean() }))
        .optional(),
    }),
  ),
});

/** Command key to the screenshot proofs its frozen plan requires, or null if unreadable. */
function requiredVisualProofKeys(plan: Json): Map<string, string[]> | null {
  const parsed = planScreenshotDeclarationsSchema.safeParse(plan);
  if (!parsed.success) return null;
  const required = new Map<string, string[]>();
  for (const command of parsed.data.commands) {
    const keys = (command.reports ?? [])
      .filter((report) => report.kind === "screenshot" && report.required)
      .map((report) => `${command.key}/${report.key}`);
    if (keys.length) required.set(command.key, keys);
  }
  return required;
}

type VisualProofRow = Tables<"session_visual_proof_assets">;

export type RunEvidenceIdentity = Pick<
  Tables<"session_validation_evidence">,
  "workspace_id" | "session_id" | "run_id" | "job_id" | "attempt_count" | "repository_id"
>;

function sameRunEvidenceIdentity(actual: RunEvidenceIdentity, expected: RunEvidenceIdentity) {
  return (
    actual.workspace_id === expected.workspace_id &&
    actual.session_id === expected.session_id &&
    actual.run_id === expected.run_id &&
    actual.job_id === expected.job_id &&
    actual.attempt_count === expected.attempt_count &&
    actual.repository_id === expected.repository_id
  );
}

async function readBrowserEvidence({
  admin,
  workspaceId,
  sessionId,
  checkpoint,
  plan,
  requiredKeys,
}: {
  admin: AdminClient;
  workspaceId: string;
  sessionId: string;
  checkpoint: RetainedValidationSource;
  plan: RunEvidenceIdentity & { commit_sha: string; validation_tree_sha: string; plan: Json };
  requiredKeys: string[];
}): Promise<BrowserVerificationEvidence | null> {
  const parsed = validationPlanSchema.safeParse(plan.plan);
  if (!parsed.success || parsed.data.version !== 2) return null;
  const recordedIdentity = browserRunIdentitySchema.safeParse({
    runId: plan.run_id,
    attemptCount: plan.attempt_count,
    commitSha: plan.commit_sha,
    treeSha: plan.validation_tree_sha,
  });
  if (!recordedIdentity.success) return null;

  const { data, error } = await admin
    .from("session_browser_verification_receipts")
    .select("records")
    .eq("workspace_id", workspaceId)
    .eq("session_id", sessionId)
    .eq("run_id", checkpoint.run_id)
    .maybeSingle();
  if (error) throw new Error("Browser verification receipts are unavailable.", { cause: error });
  if (!data) return null;
  const receipts = z.array(browserCaptureReceiptSchema).max(10).safeParse(data.records);
  if (!receipts.success) return null;

  const accessibleAssetDigests = new Map<string, string>();
  const required = new Set(requiredKeys);
  const requirements = receipts.data.flatMap((receipt) =>
    receipt.status === "captured" && required.has(`browser:${receipt.kind}:${receipt.key}`)
      ? [receipt]
      : [],
  );
  const expectedTreeSha = checkpoint.validation_tree_sha ?? plan.validation_tree_sha;
  if (
    checkpoint.output_sha === plan.commit_sha &&
    expectedTreeSha === plan.validation_tree_sha &&
    requirements.length
  ) {
    const { data: assets, error: assetError } = await admin
      .from("session_browser_verification_assets")
      .select(BROWSER_VIDEO_ASSET_FIELDS)
      .eq("workspace_id", workspaceId)
      .eq("session_id", sessionId)
      .eq("run_id", checkpoint.run_id)
      .in(
        "id",
        requirements.map(({ manifest }) => manifest.assetId),
      );
    // A failed read is not proof that the captures are missing.
    if (assetError)
      throw new Error("Browser verification assets are unavailable.", { cause: assetError });
    const byId = new Map((assets ?? []).map((asset) => [asset.id, asset]));
    for (let offset = 0; offset < requirements.length; offset += ASSET_READ_CONCURRENCY) {
      await Promise.all(
        requirements.slice(offset, offset + ASSET_READ_CONCURRENCY).map(async (receipt) => {
          const { manifest } = receipt;
          const asset = byId.get(manifest.assetId);
          if (
            !asset ||
            asset.sha256 !== manifest.sha256 ||
            asset.size_bytes !== manifest.sizeBytes
          ) {
            return;
          }
          if (
            receipt.kind === "video" &&
            (asset.duration_ms !== receipt.manifest.durationMs ||
              asset.width_px !== receipt.manifest.widthPx ||
              asset.height_px !== receipt.manifest.heightPx ||
              !asset.frame_offsets_ms ||
              asset.frame_offsets_ms.length !== receipt.manifest.frameOffsetsMs.length ||
              asset.frame_offsets_ms.some(
                (time, index) => time !== receipt.manifest.frameOffsetsMs[index],
              ) ||
              Date.parse(asset.capture_started_at ?? "") !== Date.parse(receipt.startedAt) ||
              Date.parse(asset.capture_completed_at ?? "") !== Date.parse(receipt.completedAt))
          ) {
            return;
          }
          const read =
            receipt.kind === "video" ? readPrivateBrowserVideo : readPrivateBrowserScreenshot;
          const result = await read({
            supabase: admin,
            workspaceId,
            sessionId,
            runId: checkpoint.run_id,
            asset,
            signal: AbortSignal.timeout(ASSET_READ_TIMEOUT_MS),
          });
          if (result.status === "available") accessibleAssetDigests.set(asset.id, asset.sha256);
        }),
      );
    }
  }

  return {
    expectedIdentity: {
      runId: checkpoint.run_id,
      attemptCount: checkpoint.attempt_count,
      commitSha: checkpoint.output_sha,
      treeSha: expectedTreeSha,
    },
    recordedIdentity: recordedIdentity.data,
    plan: parsed.data.browser,
    receipts: receipts.data,
    accessibleAssetDigests,
  };
}

async function readRequiredEvidenceAssets({
  admin,
  workspaceId,
  sessionId,
  runId,
  evidence,
  assets,
  visualProofs,
  requiredProofKeys,
  requiredKeys,
}: {
  admin: AdminClient;
  workspaceId: string;
  sessionId: string;
  runId: string;
  evidence: Pick<
    Tables<"session_validation_evidence">,
    "assets" | "commit_sha" | "validation_tree_sha"
  > & {
    records: ValidationEvidenceRecord[];
  };
  assets: Tables<"session_validation_assets">[];
  visualProofs: VisualProofRow[];
  requiredProofKeys: ReadonlyMap<string, readonly string[]>;
  requiredKeys: string[];
}): Promise<{ assetKeys: Set<string>; proofKeys: Set<string> }> {
  const none = () => ({ assetKeys: new Set<string>(), proofKeys: new Set<string>() });
  if (!requiredKeys.length) return none();
  const manifest = storedEvidenceAssetManifestSchema.safeParse(evidence.assets);
  if (!manifest.success) return none();

  const receiptByKey = new Map(manifest.data.map((item) => [item.key, item]));
  if (receiptByKey.size !== manifest.data.length) return none();
  const candidates = new Map(
    assets
      .filter((asset) => {
        const receipt = receiptByKey.get(asset.evidence_key);
        return (
          receipt?.required &&
          asset.required &&
          asset.kind !== "log" &&
          receipt.id === asset.id &&
          receipt.kind === asset.kind &&
          receipt.storagePath === asset.storage_path &&
          receipt.sha256 === asset.sha256 &&
          receipt.contentType === asset.content_type &&
          receipt.sizeBytes === asset.size_bytes
        );
      })
      .map((asset) => [asset.evidence_key, asset]),
  );
  // Visual proof rows are their own immutable manifest. Only a row recorded as
  // required by the frozen plan can satisfy a required screenshot.
  const plannedProofKeys = new Set([...requiredProofKeys.values()].flat());
  const proofCandidates = new Map(
    visualProofs
      .filter(
        (proof) =>
          proof.required &&
          plannedProofKeys.has(proof.evidence_key) &&
          proof.workspace_id === workspaceId &&
          proof.session_id === sessionId &&
          proof.run_id === runId,
      )
      .map((proof) => [proof.evidence_key, proof]),
  );
  // The receipt must already prove the exact unchanged code. Only download
  // reports that could move one of the policy's required commands to passed.
  const eligible = new Set(
    evaluateValidationEvidence({
      requiredKeys,
      commitSha: evidence.commit_sha,
      treeSha: evidence.validation_tree_sha,
      records: evidence.records,
      accessibleAssetKeys: new Set(candidates.keys()),
      visualProofs: {
        requiredKeys: requiredProofKeys,
        accessibleKeys: new Set(proofCandidates.keys()),
      },
    })
      .filter(({ status }) => status === "passed")
      .map(({ key }) => key),
  );
  const eligibleRecords = evidence.records.filter((record) => eligible.has(record.key));
  const neededAssets = new Set(eligibleRecords.flatMap((record) => record.reportKeys));
  const neededProofs = new Set(
    eligibleRecords.flatMap((record) => requiredProofKeys.get(record.key) ?? []),
  );
  type Read =
    | { kind: "asset"; key: string; row: Tables<"session_validation_assets"> }
    | { kind: "proof"; key: string; row: VisualProofRow };
  const queue: Read[] = [
    ...[...candidates.values()]
      .filter((asset) => neededAssets.has(asset.evidence_key))
      .map((row): Read => ({ kind: "asset", key: row.evidence_key, row })),
    ...[...proofCandidates.values()]
      .filter((proof) => neededProofs.has(proof.evidence_key))
      .map((row): Read => ({ kind: "proof", key: row.evidence_key, row })),
  ];
  const verified = none();
  if (!queue.length) return verified;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<ReturnType<typeof none>>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(none());
    }, ASSET_READ_TIMEOUT_MS);
  });
  const verify = async () => {
    for (let item = queue.shift(); item && !controller.signal.aborted; item = queue.shift()) {
      try {
        const result =
          item.kind === "asset"
            ? await readPrivateValidationAsset({
                supabase: admin,
                workspaceId,
                asset: item.row,
                signal: controller.signal,
              })
            : await readPrivateVisualProof({
                supabase: admin,
                workspaceId,
                sessionId,
                runId,
                asset: item.row,
                signal: controller.signal,
              });
        if (!controller.signal.aborted && result.status === "available")
          (item.kind === "asset" ? verified.assetKeys : verified.proofKeys).add(item.key);
      } catch {
        // An inaccessible report cannot satisfy the command, even if its row exists.
      }
    }
  };
  try {
    return await Promise.race([
      Promise.all(
        Array.from({ length: Math.min(queue.length, ASSET_READ_CONCURRENCY) }, verify),
      ).then(() => verified),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

type RetainedValidationSource = RunEvidenceIdentity & {
  output_sha: string;
  /** Older accepted PR checkpoints identify the commit and derive the tree from evidence. */
  validation_tree_sha?: string;
};

export type ExactRunValidationSource = RetainedValidationSource & {
  validation_tree_sha: string;
};

/** Read the exact run's command and browser evidence and verify required private assets. */
export async function readRetainedRunValidationEvidence({
  admin,
  checkpoint,
  requiredKeys,
}: {
  admin: AdminClient;
  checkpoint: RetainedValidationSource | null;
  requiredKeys: string[];
}) {
  if (!checkpoint) {
    return {
      evidenceRow: null,
      evidence: null,
      evidenceAssets: [],
      accessibleAssetKeys: new Set<string>(),
      visualProofs: NO_RETAINED_VISUAL_PROOFS,
      browserEvidence: null,
    };
  }

  const [evidenceResult, planResult, assetsResult] = await Promise.all([
    admin
      .from("session_validation_evidence")
      .select(
        "workspace_id, session_id, run_id, job_id, attempt_count, repository_id, commit_sha, validation_tree_sha, records, assets, created_at",
      )
      .eq("workspace_id", checkpoint.workspace_id)
      .eq("session_id", checkpoint.session_id)
      .eq("run_id", checkpoint.run_id)
      .maybeSingle(),
    requiredKeys.length
      ? admin
          .from("session_validation_plans")
          .select(
            "workspace_id, session_id, run_id, job_id, attempt_count, repository_id, commit_sha, validation_tree_sha, plan",
          )
          .eq("workspace_id", checkpoint.workspace_id)
          .eq("session_id", checkpoint.session_id)
          .eq("run_id", checkpoint.run_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    // Read beside the receipt, and used only if that receipt is this exact run's.
    admin
      .from("session_validation_assets")
      .select(
        "id, workspace_id, session_id, run_id, evidence_key, kind, required, size_bytes, storage_path, sha256, content_type",
      )
      .eq("workspace_id", checkpoint.workspace_id)
      .eq("session_id", checkpoint.session_id)
      .eq("run_id", checkpoint.run_id)
      .order("id", { ascending: true })
      .limit(MAX_EVIDENCE_ASSETS),
  ]);
  const readError = evidenceResult.error ?? planResult.error;
  if (readError) throw new Error("Validation evidence is unavailable.", { cause: readError });
  const evidenceRow =
    evidenceResult.data && sameRunEvidenceIdentity(evidenceResult.data, checkpoint)
      ? evidenceResult.data
      : null;
  const parsedRecords = evidenceRow
    ? storedEvidenceRecordsSchema.safeParse(evidenceRow.records)
    : null;
  const plan = planResult.data;
  // A frozen plan that names required screenshots binds them to its commands.
  // An unreadable plan cannot vouch for anything, so it is treated as stale.
  const requiredProofKeys = plan ? requiredVisualProofKeys(plan.plan) : new Map<string, string[]>();
  const evidenceMatchesAcceptedSource = Boolean(
    requiredProofKeys &&
    evidenceRow &&
    evidenceRow.commit_sha === checkpoint.output_sha &&
    (checkpoint.validation_tree_sha === undefined ||
      checkpoint.validation_tree_sha === evidenceRow.validation_tree_sha) &&
    (!plan ||
      (sameRunEvidenceIdentity(plan, checkpoint) &&
        plan.commit_sha === checkpoint.output_sha &&
        plan.validation_tree_sha === evidenceRow.validation_tree_sha)),
  );
  let accessibleAssetKeys: ReadonlySet<string> = new Set();
  let accessibleProofKeys: ReadonlySet<string> = new Set();
  let evidenceAssets: Tables<"session_validation_assets">[] = [];
  if (evidenceRow && parsedRecords?.success) {
    if (assetsResult.error)
      throw new Error("Validation evidence assets are unavailable.", { cause: assetsResult.error });
    const scopedAssets = (assetsResult.data ?? []).filter(
      (asset) =>
        asset.workspace_id === evidenceRow.workspace_id &&
        asset.session_id === evidenceRow.session_id &&
        asset.run_id === evidenceRow.run_id,
    );
    evidenceAssets = scopedAssets;
    if (evidenceMatchesAcceptedSource && requiredProofKeys) {
      let visualProofs: VisualProofRow[] = [];
      if (requiredProofKeys.size) {
        const { data: proofs, error: proofError } = await admin
          .from("session_visual_proof_assets")
          .select(VISUAL_PROOF_FIELDS)
          .eq("workspace_id", checkpoint.workspace_id)
          .eq("session_id", checkpoint.session_id)
          .eq("run_id", evidenceRow.run_id)
          .eq("required", true)
          .order("id", { ascending: true })
          .limit(MAX_EVIDENCE_ASSETS);
        if (proofError)
          throw new Error("Validation visual proofs are unavailable.", { cause: proofError });
        visualProofs = proofs ?? [];
      }
      const verified = await readRequiredEvidenceAssets({
        admin,
        workspaceId: checkpoint.workspace_id,
        sessionId: checkpoint.session_id,
        runId: evidenceRow.run_id,
        evidence: { ...evidenceRow, records: parsedRecords.data },
        assets: scopedAssets,
        visualProofs,
        requiredProofKeys,
        requiredKeys,
      });
      accessibleAssetKeys = verified.assetKeys;
      accessibleProofKeys = verified.proofKeys;
    }
  }

  const browserEvidence =
    plan &&
    sameRunEvidenceIdentity(plan, checkpoint) &&
    requiredKeys.some(isBrowserEvidenceRequirement)
      ? await readBrowserEvidence({
          admin,
          workspaceId: checkpoint.workspace_id,
          sessionId: checkpoint.session_id,
          checkpoint,
          plan,
          requiredKeys,
        })
      : null;

  const visualProofs: RetainedVisualProofs = {
    requiredKeys: requiredProofKeys ?? new Map(),
    accessibleKeys: accessibleProofKeys,
  };
  return {
    evidenceRow,
    evidence:
      parsedRecords?.success && evidenceRow
        ? {
            commitSha: evidenceRow.commit_sha,
            validationTreeSha: evidenceRow.validation_tree_sha,
            records: evidenceMatchesAcceptedSource
              ? parsedRecords.data
              : parsedRecords.data.map(
                  (record): StoredEvidenceRecord => ({
                    ...record,
                    status: "stale",
                  }),
                ),
            accessibleAssetKeys,
            visualProofs,
          }
        : null,
    evidenceAssets,
    accessibleAssetKeys,
    visualProofs,
    browserEvidence,
  };
}

/** Evaluate required evidence against an independently pinned run, commit, and validation tree. */
export async function evaluateExactRunValidationEvidence({
  admin,
  source,
  requiredKeys,
}: {
  admin: AdminClient;
  source: ExactRunValidationSource;
  requiredKeys: string[];
}) {
  const { evidence, accessibleAssetKeys, visualProofs, browserEvidence } =
    await readRetainedRunValidationEvidence({
      admin,
      checkpoint: source,
      requiredKeys,
    });
  return evaluateValidationEvidence({
    requiredKeys,
    commitSha: source.output_sha,
    treeSha: source.validation_tree_sha,
    records: evidence?.records ?? [],
    accessibleAssetKeys,
    visualProofs,
    browserEvidence,
  });
}
