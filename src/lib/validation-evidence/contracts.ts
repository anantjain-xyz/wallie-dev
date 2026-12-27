import { z } from "zod";

import { browserVerificationPlanSchema } from "./browser-contract";

export const VALIDATION_EVIDENCE_BUCKET = "session-validation-evidence";
/** Matches the 24-hour attempt and phase-timing ceiling; execution still clips to the live runway. */
export const MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS = 86_400;
/** Longest accepted `command` string; a longer one fails the whole plan at handoff. */
export const MAX_VALIDATION_COMMAND_LENGTH = 4096;
export const MAX_VALIDATION_COMMANDS = 20;
export const MAX_VALIDATION_COMMAND_REPORTS = 10;
export const MAX_VALIDATION_REPORT_PATH_LENGTH = 500;
/** Every log and report is stored as `<command key>/log` or `<command key>/<report key>`. */
export const MAX_VALIDATION_ASSETS = 100;
export const MAX_VALIDATION_ASSET_KEY_LENGTH = 200;
export const VALIDATION_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/;

const evidenceKey = z
  .string()
  .min(1)
  .max(MAX_VALIDATION_ASSET_KEY_LENGTH)
  .regex(VALIDATION_KEY_PATTERN);
const reportSchema = z
  .object({
    key: evidenceKey,
    path: z
      .string()
      .min(1)
      .max(MAX_VALIDATION_REPORT_PATH_LENGTH)
      .refine(
        (value) =>
          !value.startsWith("/") &&
          !value.split("/").some((part) => ["", ".", ".."].includes(part)) &&
          !/[\\\x00-\x1f]/.test(value),
      ),
    kind: z.enum(["report", "screenshot", "preview"]),
    required: z.boolean(),
  })
  .strict();

const commands = z
  .array(
    z
      .object({
        key: evidenceKey,
        command: z.string().min(1).max(MAX_VALIDATION_COMMAND_LENGTH),
        timeoutSeconds: z.number().int().min(1).max(MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS),
        reports: z.array(reportSchema).max(MAX_VALIDATION_COMMAND_REPORTS).default([]),
      })
      .strict(),
  )
  .max(MAX_VALIDATION_COMMANDS);

/** Execution instructions frozen on one run, never an assertion that checks passed. */
export const validationPlanSchema = z
  .discriminatedUnion("version", [
    z.strictObject({ version: z.literal(1), commands }),
    z.strictObject({ version: z.literal(2), commands, browser: browserVerificationPlanSchema }),
  ])
  .superRefine((config, context) => {
    const keys = config.commands.map((command) => command.key);
    const assetKeys = config.commands.flatMap((command) => [
      `${command.key}/log`,
      ...command.reports.map((report) => `${command.key}/${report.key}`),
    ]);
    if (
      new Set(keys).size !== keys.length ||
      new Set(assetKeys).size !== assetKeys.length ||
      assetKeys.length > MAX_VALIDATION_ASSETS ||
      assetKeys.some((key) => key.length > MAX_VALIDATION_ASSET_KEY_LENGTH)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Evidence identities must be unique and bounded.",
      });
    }
  });

export type ValidationPlan = z.infer<typeof validationPlanSchema>;

/** Stored OP-507 harness receipts are re-validated before any can support Ready. */
export const storedEvidenceRecordSchema = z.object({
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

export type ValidationEvidenceRecord = z.infer<typeof storedEvidenceRecordSchema>;

export type ValidationEvidenceAsset = {
  id: string;
  key: string;
  kind: "report" | "screenshot" | "preview" | "log";
  required: boolean;
  bytes: Buffer;
  contentType: string;
};

export type CapturedVisualProof = {
  id: string;
  /** The producing command; keys may contain "/", so never parse it from `key`. */
  commandKey: string;
  key: string;
  label: string;
  required: boolean;
  bytes: Buffer;
  width: number;
  height: number;
};

export type CapturedValidationEvidence = {
  commitSha: string;
  treeSha: string;
  records: ValidationEvidenceRecord[];
  assets: ValidationEvidenceAsset[];
  visualProofs: CapturedVisualProof[];
};
