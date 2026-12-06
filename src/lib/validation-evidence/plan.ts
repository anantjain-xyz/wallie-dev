import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { readSandboxBoundedTextFile } from "@/lib/sandbox/bounded-text-file";
import type { Database } from "@/lib/supabase/database.types";
import type { SandboxHandle } from "@/lib/sandbox/types";
import { readValidationIdentity, redactValidationCommand, redactValidationText } from "./capture";
import { browserRunIdentitySchema } from "./browser-contract";
import { validationPlanSchema, type ValidationPlan } from "./contracts";

const MAX_PLAN_BYTES = 64 * 1024;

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

- Use this version-1 JSON shape: {"version":1,"commands":[{"key":"tests","command":"<repository test command>","timeoutSeconds":120,"reports":[]}]}
- Choose commands appropriate to this task and preserve any required evidence keys from the delivery policy. Each key must be unique. Include at most 20 commands; each timeout is 1–300 seconds.`,
    ...budget,
    `- Commands must be noninteractive and leave the source unchanged. For a report, add {"key":"report","path":"tests.json","required":true,"kind":"report"} and write it to \`$WALLIE_EVIDENCE_DIR/tests.json\` during execution. Report paths are relative to that fresh output directory. Command stdout/stderr logs are retained only up to 64 KiB and discarded when larger; write structured output to a report in \`$WALLIE_EVIDENCE_DIR\` (up to 1 MiB) if reviewers need to inspect it.
- If a policy requests visual verification, use version 2 with the same commands and a browser array. Each check has a unique key, a local path, timeoutSeconds (1–30), up to 12 interactions with action (click or expectVisible) and testId, regionTestId, excludedTestIds, and evidence entries with kind (screenshot or video) and boolean required. Wallie resolves its own isolated app target. Name visual requirements browser:<kind>:<check key>. Visual requests remain unavailable without an approved isolated capture runtime.
- Keep credentials and results out of the plan. Use environment variables for credentials. A plan is a request to execute checks, never proof that they passed.
- Set each timeoutSeconds to a realistic upper limit for that one command, not the maximum, and avoid duplicating an equivalent required check in the plan. Wallie runs that final check on the exact checkpoint; use targeted self-checks as needed while editing.
- Leave commands empty for prose-only work. Do not create, edit, or commit \`.wallie/validation-evidence.json\`; it is obsolete and is never read. These run-specific instructions supersede earlier instructions to commit that file.`,
  ].join("\n");
}

export async function prepareValidationPlan(sandbox: SandboxHandle, runId: string): Promise<void> {
  await sandbox.writeFile(validationPlanPath(runId), JSON.stringify({ version: 1, commands: [] }), {
    mode: 0o600,
  });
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
  if (text === null) throw new Error("Validation plan is unavailable or exceeds its limit.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Validation plan is invalid.");
  }
  const parsed = validationPlanSchema.safeParse(value);
  if (!parsed.success) throw new Error("Validation plan is invalid.");
  const metadata = JSON.stringify({
    commands: parsed.data.commands.map(({ key, reports }) => ({ key, reports })),
    browser: parsed.data.version === 2 ? parsed.data.browser : undefined,
  });
  if (
    redactValidationText(metadata, input.secrets) !== metadata ||
    parsed.data.commands.some(
      ({ command }) => redactValidationCommand(command, input.secrets) !== command,
    )
  )
    throw new Error("Validation plan contains sensitive material.");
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
  const identity = await readValidationIdentity(input.sandbox, input.signal);
  if (!identity.clean || identity.commitSha !== input.commitSha)
    throw new Error("Validation checkpoint changed before plan capture.");
  const request = input.admin.rpc("pin_session_validation_plan", {
    p_run_id: input.runId,
    p_commit_sha: input.commitSha,
    p_validation_tree_sha: identity.treeSha,
    p_plan: plan,
  });
  const { data, error } = await (input.signal ? request.abortSignal(input.signal) : request);
  input.signal?.throwIfAborted();
  if (
    error ||
    !data ||
    data.run_id !== input.runId ||
    data.commit_sha !== input.commitSha ||
    data.validation_tree_sha !== identity.treeSha
  )
    throw new Error("Validation plan could not be saved.");
  const storedPlan = validationPlanSchema.parse(data.plan);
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
