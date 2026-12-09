/**
 * Files that predate a discipline rule and still violate it. The rule is off
 * only for these exact files, so new files are held to it. Remove a path once
 * its file is fixed; never add one. `src/verifiers/frozen-lint-violations.test.ts`
 * fails when a listed file is missing or no longer violates its rule.
 */
export const frozenLintViolations = {
  /** Direct `process.env` reads that bypass the Zod schemas in `src/env/`. */
  "wallie-discipline/no-direct-env-access": [
    "src/app/layout.tsx",
    "src/lib/codex/device-auth.ts",
    "src/lib/factory-benchmarks/qualified-trial.ts",
    "src/lib/factory-benchmarks/replay-sandbox.ts",
    "src/lib/sandbox-connections/server.ts",
    "src/lib/sandbox/fake.ts",
    "src/lib/sandbox/index.ts",
    "src/lib/server-timing.ts",
    "src/lib/supabase/middleware.ts",
    "src/worker/config.ts",
  ],
  /** `catch {` blocks without an `// intentional: <reason>` comment. */
  "wallie-discipline/intentional-bare-catch": [
    "cloudflare/index.ts",
    "cloudflare/websocket.ts",
    "src/lib/pipeline/approval.ts",
    "src/lib/pipeline/auto-approve-plan.ts",
    "src/lib/pipeline/canonical-pr-api.ts",
    "src/lib/pipeline/canonical-pr-git.ts",
    "src/lib/pipeline/canonical-pr-publisher.ts",
    "src/lib/pipeline/canonical-pr-summary.ts",
    "src/lib/pipeline/checkpoint-cleanup-git.ts",
    "src/lib/pipeline/checkpoint-publication.ts",
    "src/lib/pipeline/git-continuity-release.ts",
    "src/lib/pipeline/pr-readiness.ts",
    "src/lib/pipeline/processor.ts",
    "src/lib/pipeline/repository-context.ts",
    "src/lib/pipeline/retry-checkpoint-git.ts",
    "src/lib/pipeline/review-dispositions.ts",
    "src/lib/pipeline/review-ready-hold.ts",
    "src/lib/pipeline/run-failure.ts",
    "src/lib/pipeline/source-delivery-git-core.ts",
    "src/lib/pipeline/source-delivery-sandbox.ts",
    "src/lib/pipeline/source-delivery.ts",
    "src/worker/cloudflare/dispatch.ts",
    "src/worker/reconciler.ts",
  ],
  /** Client forms that rethrow a caught error as a new message without `cause`. */
  "preserve-caught-error": [
    "src/features/factory-agents/agent-prompt-form.tsx",
    "src/features/factory-automations/automation-editor.tsx",
    "src/features/factory-scorers/scorer-form.tsx",
  ],
};
