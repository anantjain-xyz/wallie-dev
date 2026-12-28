import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AttemptHandoffError,
  safeDatabaseErrorCode,
  safeDiagnosticErrorName,
  ValidationDiagnosticError,
  type ValidationIncompleteDiagnostic,
} from "@/lib/pipeline/attempt-handoff";
import { readSandboxBoundedTextFile } from "@/lib/sandbox/bounded-text-file";
import type { Database } from "@/lib/supabase/database.types";
import type { SandboxHandle } from "@/lib/sandbox/types";
import { readValidationIdentity, redactValidationCommand, redactValidationText } from "./capture";
import {
  BROWSER_CHECK_KEY_PATTERN,
  BROWSER_TEST_ID_PATTERN,
  BROWSER_VIDEO_FRAME_MS,
  browserRunIdentitySchema,
  MAX_BROWSER_CHECK_EXCLUDED_TEST_IDS,
  MAX_BROWSER_CHECK_INTERACTIONS,
  MAX_BROWSER_CHECK_PATH_LENGTH,
  MAX_BROWSER_CHECK_TIMEOUT_SECONDS,
  MAX_BROWSER_CHECKS,
} from "./browser-contract";
import {
  MAX_VALIDATION_ASSET_KEY_LENGTH,
  MAX_VALIDATION_ASSETS,
  MAX_VALIDATION_COMMAND_LENGTH,
  MAX_VALIDATION_COMMAND_REPORTS,
  MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS,
  MAX_VALIDATION_COMMANDS,
  MAX_VALIDATION_REPORT_PATH_LENGTH,
  VALIDATION_KEY_PATTERN,
  validationPlanSchema,
  type ValidationPlan,
} from "./contracts";

const MAX_PLAN_BYTES = 64 * 1024;
const ALLOWED_PLAN_SCHEMA_FIELDS = new Set([
  "version",
  "commands",
  "key",
  "command",
  "timeoutSeconds",
  "reports",
  "path",
  "kind",
  "required",
  "browser",
  "interactions",
  "action",
  "testId",
  "regionTestId",
  "excludedTestIds",
  "evidence",
]);

function validationPlanSchemaDiagnostic(
  issues: ReadonlyArray<{ code: string; path: ReadonlyArray<string | number> }>,
): ValidationIncompleteDiagnostic {
  const first = issues[0];
  if (!first) return { stage: "plan", failure: "invalid_schema" };
  const safeSegments: string[] = [];
  for (const segment of first.path) {
    if (
      typeof segment === "number" &&
      Number.isInteger(segment) &&
      segment >= 0 &&
      segment < 1000
    ) {
      safeSegments.push(String(segment));
    } else if (typeof segment === "string" && ALLOWED_PLAN_SCHEMA_FIELDS.has(segment)) {
      safeSegments.push(segment);
    } else {
      break;
    }
  }
  const path = safeSegments.length ? safeSegments.join(".") : undefined;
  return {
    stage: "plan",
    failure: "invalid_schema",
    ...(path ? { path } : {}),
    issue: first.code,
  };
}

export function validationPlanPath(runId: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(runId)) throw new Error("Invalid validation run identity.");
  return `/tmp/wallie-validation-plan-${runId}.json`;
}

/**
 * `guaranteedRunwayMs` is the validation time Wallie holds back for this attempt
 * even when the agent uses its whole turn. Source capture and plan pinning run
 * inside it before the first command. Omit it when no deadline applies.
 */
export function validationPlanInstructions(runId: string, guaranteedRunwayMs?: number): string {
  const seconds =
    guaranteedRunwayMs === undefined ? undefined : Math.floor(guaranteedRunwayMs / 1000);
  const budget =
    seconds === undefined
      ? []
      : [
          seconds >= 1
            ? `- All commands share one validation window that opens when you finish. About ${seconds} seconds are guaranteed for it; finishing earlier leaves more, up to the rest of this attempt. Wallie first captures the source and saves the plan inside that window, then runs the commands in order and stops each one at its own timeoutSeconds or at the end of the window, whichever comes first. A command still running when the window ends fails the whole attempt, so choose checks whose combined real run time fits well inside ${seconds} seconds.`
            : "- Almost no validation time remains in this attempt. Keep the plan to the fewest and fastest checks; a command still running when the validation window ends fails the whole attempt.",
        ];
  return [
    `## Run validation plan

Write this run's validation commands to \`${validationPlanPath(runId)}\` before finishing. Wallie has initialized it with an empty plan. This file is outside the source checkout; Wallie saves an immutable copy with this run and independently executes it against the captured commit.

- Use this version-1 JSON shape: {"version":1,"commands":[{"key":"tests","command":"<repository test command>","timeoutSeconds":120,"reports":[]}]}. Wallie rejects the whole plan, and fails this attempt, when it has any other field, breaks a limit below, or is larger than ${MAX_PLAN_BYTES / 1024} KiB.
- Choose commands appropriate to this task and preserve any required evidence keys from the delivery policy. Each key must be unique. Include at most ${MAX_VALIDATION_COMMANDS} commands; each timeout is 1–${MAX_VALIDATION_COMMAND_TIMEOUT_SECONDS} seconds.
- Every command key and report key matches \`${VALIDATION_KEY_PATTERN.source}\`, so it has no spaces or colons. A command has at most ${MAX_VALIDATION_COMMAND_REPORTS} reports, each with its own key other than \`log\`. \`<command key>/log\` and \`<command key>/<report key>\` each have at most ${MAX_VALIDATION_ASSET_KEY_LENGTH} characters, and the plan has at most ${MAX_VALIDATION_ASSETS} of them in all.
- Each command string must be at most ${MAX_VALIDATION_COMMAND_LENGTH} characters; Wallie rejects the whole plan, and fails this attempt, when any command is longer. Prefer short repository commands; when a check truly needs a longer script, commit it in the checkout as part of the change and make the command a short call to it. Check every command's length before you finish.`,
    ...budget,
    `- Commands must be noninteractive and leave the source unchanged. For a report, add {"key":"report","path":"tests.json","required":true,"kind":"report"} and write it to \`$WALLIE_EVIDENCE_DIR/tests.json\` during execution. Report paths are relative to that fresh output directory, without \`.\` or \`..\` parts, and each report path has at most ${MAX_VALIDATION_REPORT_PATH_LENGTH} characters. Command stdout/stderr logs are retained only up to 64 KiB and discarded when larger; write structured output to a report in \`$WALLIE_EVIDENCE_DIR\` (up to 1 MiB) if reviewers need to inspect it.
- For user-facing visual proof, add {"key":"desktop","path":"desktop.png","required":false,"kind":"screenshot"} and write a full-page PNG (up to 2 MiB, 2560×8000) into \`$WALLIE_EVIDENCE_DIR/desktop.png\`. Wallie sanitizes it, retains it privately, and links it from the pull request and Review Workbench. Command screenshots never satisfy a \`browser:screenshot:*\` or \`browser:video:*\` delivery requirement.
- If a policy requests visual verification, use version 2 with the same commands and a browser array of 1–${MAX_BROWSER_CHECKS} checks. Each check has a unique key that matches \`${BROWSER_CHECK_KEY_PATTERN.source}\`, a local path that starts with \`/\` and has at most ${MAX_BROWSER_CHECK_PATH_LENGTH} characters without a query or fragment, timeoutSeconds (1–${MAX_BROWSER_CHECK_TIMEOUT_SECONDS}), up to ${MAX_BROWSER_CHECK_INTERACTIONS} interactions with action (click or expectVisible) and testId, regionTestId, up to ${MAX_BROWSER_CHECK_EXCLUDED_TEST_IDS} excludedTestIds that are all different and leave out regionTestId, and one evidence entry per kind (screenshot or video) with boolean required. A video records ${BROWSER_VIDEO_FRAME_MS / 1000} seconds for the first view and for each interaction, so its timeoutSeconds must cover that plus time to load the page. Every test ID matches \`${BROWSER_TEST_ID_PATTERN.source}\`. Wallie resolves its own isolated app target. Name visual requirements browser:<kind>:<check key>. Visual requests remain unavailable without an approved isolated capture runtime.
- Keep credentials and results out of the plan. Use environment variables for credentials: a command may name a credential only as one variable reference, such as \`$TOKEN\` or \`\${TOKEN}\`, in an assignment, a quoted header, a URL parameter or a JSON field. Wallie rejects a plan that gives a credential name any other value, including a default or a command substitution. A plan is a request to execute checks, never proof that they passed.
- Set each timeoutSeconds to a realistic upper limit for that one command—leaving headroom above its observed run time, not below it and not the maximum—and avoid duplicating an equivalent required check in the plan. Wallie runs that final check on the exact checkpoint; use targeted self-checks as needed while editing.
- Do not add or edit files under any \`.claude/\`, \`.codex/\` or \`.cursor/\` directory in the repository (deleting them is allowed). Wallie cannot save such a change and the whole attempt fails, even if the commit is later reverted or came from merging the base branch, so check what a merge would bring in first.
- Leave commands empty for prose-only work. Do not create, edit, or commit \`.wallie/validation-evidence.json\`; it is obsolete and is never read. These run-specific instructions supersede earlier instructions to commit that file.`,
  ].join("\n");
}

/**
 * Initialize the run's plan file: empty, or (for an automatic CI repair) the
 * frozen plan of the version CI failed on, so its screenshot proofs carry
 * forward with the same keys and requiredness unless the agent changes them.
 */
export async function prepareValidationPlan(
  sandbox: SandboxHandle,
  runId: string,
  initial?: ValidationPlan,
): Promise<void> {
  const plan = initial ? validationPlanSchema.parse(initial) : { version: 1, commands: [] };
  await sandbox.writeFile(validationPlanPath(runId), JSON.stringify(plan), { mode: 0o600 });
}

/**
 * The frozen plan of an earlier run of the same session, or null when it is
 * missing or no longer parses. A repair without it starts from an empty plan.
 */
export async function loadCarriedValidationPlan(
  admin: SupabaseClient<Database>,
  source: { sessionId: string; workspaceId: string; runId: string },
): Promise<ValidationPlan | null> {
  const { data, error } = await admin
    .from("session_validation_plans")
    .select("plan")
    .eq("run_id", source.runId)
    .eq("session_id", source.sessionId)
    .eq("workspace_id", source.workspaceId)
    .maybeSingle();
  if (error || !data) return null;
  const parsed = validationPlanSchema.safeParse(data.plan);
  return parsed.success ? parsed.data : null;
}

const CARRIED_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/** Screenshot reports a carried plan declares, as `command/report` keys with requiredness. */
export function carriedScreenshotProofs(
  plan: ValidationPlan,
): Array<{ key: string; required: boolean }> {
  return plan.commands.flatMap((command) =>
    command.reports
      .filter((report) => report.kind === "screenshot")
      .map((report) => ({ key: `${command.key}/${report.key}`, required: report.required }))
      .filter((proof) => CARRIED_KEY.test(proof.key)),
  );
}

/** Trusted guidance for a run whose plan file starts from an earlier run's frozen plan. */
export const CARRIED_VALIDATION_PLAN_INSTRUCTIONS =
  "- The plan file starts from the validation plan of the version CI failed on. Keep its commands unless the repair requires changing them, and fix commands that are themselves broken rather than removing checks.";

/** Trusted guidance that introduces the carried screenshot proofs that follow it. */
export const CARRIED_SCREENSHOT_PROOF_INSTRUCTIONS =
  "- Keep the screenshot proofs listed in the carried validation plan data below with the same keys and requiredness so reviewers can compare versions.";

/**
 * The carried plan's screenshot proofs, one per line. The keys come from a plan
 * an earlier agent run wrote, so callers must classify this text as untrusted.
 */
export function carriedScreenshotProofList(plan: ValidationPlan): string {
  return carriedScreenshotProofs(plan)
    .map((proof) => `${proof.key} (${proof.required ? "required" : "optional"})`)
    .join("\n");
}

/**
 * The size of a plan as `pin_session_validation_plan` measures it: `jsonb` text
 * has a space after every colon and comma, unlike the file an agent may write.
 */
function storedPlanBytes(value: unknown): number {
  const isArray = Array.isArray(value);
  if (!isArray && (typeof value !== "object" || value === null))
    return Buffer.byteLength(JSON.stringify(value));
  const members = isArray
    ? value.map(storedPlanBytes)
    : Object.entries(value).map(
        ([key, member]) => storedPlanBytes(key) + ": ".length + storedPlanBytes(member),
      );
  const separators = Math.max(0, members.length - 1) * ", ".length;
  return members.reduce((total, bytes) => total + bytes, "{}".length + separators);
}

export async function readValidationPlan(input: {
  sandbox: SandboxHandle;
  runId: string;
  secrets: readonly string[];
  signal?: AbortSignal;
}): Promise<ValidationPlan> {
  const text = await readSandboxBoundedTextFile({
    sandbox: input.sandbox,
    path: validationPlanPath(input.runId),
    maxBytes: MAX_PLAN_BYTES,
    signal: input.signal,
  });
  const unreadable = () =>
    new ValidationDiagnosticError("Validation plan is unavailable or exceeds its limit.", {
      stage: "plan",
      failure: "plan_unreadable",
    });
  if (text === null) throw unreadable();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ValidationDiagnosticError("Validation plan is invalid.", {
      stage: "plan",
      failure: "invalid_json",
    });
  }
  const parsed = validationPlanSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationDiagnosticError(
      "Validation plan is invalid.",
      validationPlanSchemaDiagnostic(parsed.error.issues),
    );
  }
  if (storedPlanBytes(parsed.data) > MAX_PLAN_BYTES) throw unreadable();
  const metadata = JSON.stringify({
    commands: parsed.data.commands.map(({ key, reports }) => ({ key, reports })),
    browser: parsed.data.version === 2 ? parsed.data.browser : undefined,
  });
  if (
    redactValidationText(metadata, input.secrets) !== metadata ||
    parsed.data.commands.some(
      ({ command }) => redactValidationCommand(command, input.secrets) !== command,
    )
  ) {
    throw new ValidationDiagnosticError("Validation plan contains sensitive material.", {
      stage: "plan",
      failure: "sensitive_material",
    });
  }
  return parsed.data;
}

/** Persist before executing, then use the database's immutable copy. */
export async function pinValidationPlan(input: {
  admin: SupabaseClient<Database>;
  sandbox: SandboxHandle;
  runId: string;
  commitSha: string;
  secrets: readonly string[];
  signal?: AbortSignal;
}): Promise<
  | { plan: Extract<ValidationPlan, { version: 1 }>; treeSha: string }
  | {
      plan: Extract<ValidationPlan, { version: 2 }>;
      treeSha: string;
      browserIdentity: import("./browser-contract").BrowserRunIdentity;
    }
> {
  const plan = await readValidationPlan(input);
  let identity: Awaited<ReturnType<typeof readValidationIdentity>>;
  try {
    identity = await readValidationIdentity(input.sandbox, input.signal);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof AttemptHandoffError) throw error;
    throw new ValidationDiagnosticError("Validation source identity is unavailable.", {
      stage: "plan",
      failure: "identity_probe_failed",
      errorName: safeDiagnosticErrorName(error),
    });
  }
  if (!identity.clean || identity.commitSha !== input.commitSha) {
    throw new ValidationDiagnosticError("Validation checkpoint changed before plan capture.", {
      stage: "plan",
      failure: !identity.clean ? "checkpoint_dirty" : "checkpoint_sha_mismatch",
    });
  }
  const request = input.admin.rpc("pin_session_validation_plan", {
    p_run_id: input.runId,
    p_commit_sha: input.commitSha,
    p_validation_tree_sha: identity.treeSha,
    p_plan: plan,
  });
  const { data, error } = await (input.signal ? request.abortSignal(input.signal) : request);
  input.signal?.throwIfAborted();
  if (error) {
    const errorCode = safeDatabaseErrorCode(error);
    throw new ValidationDiagnosticError("Validation plan could not be saved.", {
      stage: "plan",
      failure: "pin_rpc_failed",
      ...(errorCode ? { errorCode } : {}),
    });
  }
  if (
    !data ||
    data.run_id !== input.runId ||
    data.commit_sha !== input.commitSha ||
    data.validation_tree_sha !== identity.treeSha
  ) {
    throw new ValidationDiagnosticError("Validation plan could not be saved.", {
      stage: "plan",
      failure: "pin_response_mismatch",
    });
  }
  const stored = validationPlanSchema.safeParse(data.plan);
  if (!stored.success) {
    throw new ValidationDiagnosticError("Validation plan is invalid.", {
      ...validationPlanSchemaDiagnostic(stored.error.issues),
      failure: "stored_plan_invalid",
    });
  }
  const storedPlan = stored.data;
  if (storedPlan.version === 1) return { plan: storedPlan, treeSha: identity.treeSha };
  return {
    plan: storedPlan,
    treeSha: identity.treeSha,
    browserIdentity: browserRunIdentitySchema.parse({
      runId: data.run_id,
      attemptCount: data.attempt_count,
      commitSha: data.commit_sha,
      treeSha: data.validation_tree_sha,
    }),
  };
}
