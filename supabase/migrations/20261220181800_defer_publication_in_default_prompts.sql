-- Remove directives that contradict Wallie's fixed Git publication policy
-- from the default Build prompt and operating rules. Wallie's trusted
-- publisher pushes the session branch and opens the pull request after the
-- run, so the defaults no longer ask the agent to publish, report a PR, or
-- force-push when asked.
--
-- Only rows that still hold the exact previous default text are upgraded;
-- workspace-customized prompts and operating rules are left unchanged. The
-- previous defaults are captured from the functions before they are replaced.

create temporary table previous_default_prompts as
select
  (
    select stage.prompt_template_md
    from internal.default_pipeline_stages() as stage
    where stage.slug = 'build'
  ) as build_prompt_template_md,
  internal.default_pipeline_operating_rules() as operating_rules_md;

create or replace function internal.default_pipeline_stages()
returns table (
  stage_position integer,
  slug text,
  name text,
  description text,
  prompt_template_md text
)
language sql
immutable
set search_path = ''
as $$
  values
    (
      1,
      'plan',
      'Plan',
      'Frame the problem and lock the plan: spec, acceptance criteria, technical approach, and reproduction signal.',
      '## Plan Request' || E'\n\n' ||
      '{{session.title}}' || E'\n\n' ||
      '## User Request' || E'\n\n' ||
      '{{session.prompt}}' || E'\n\n' ||
      '{{#if attempt.feedback}}## Previous Feedback (Attempt {{attempt.number}})' || E'\n\n' ||
      '{{attempt.feedback}}' || E'\n{{/if}}' || E'\n\n' ||
      '## Instructions' || E'\n\n' ||
      'Produce a reviewable plan only. Do not modify files, run implementation commands, create branches, install dependencies, or make code changes.' || E'\n\n' ||
      'Cover:' || E'\n' ||
      '- **Problem & goals** — what we are solving and why, plus explicit non-goals.' || E'\n' ||
      '- **Acceptance criteria** — a concrete checklist the Build stage will tick off item by item. If the request names any validation, test plan, or testing steps, copy them verbatim as required items (no optional downgrade). For user-facing work, include a UI walkthrough (launch path → interaction → expected result) as a required criterion.' || E'\n' ||
      '- **Reproduction signal** — the current behavior before any change: the command, output, or UI state that demonstrates the problem (or confirms the feature is absent).' || E'\n' ||
      '- **Technical approach** — key files, data model, API surface, and how the change fits existing patterns.' || E'\n' ||
      '- **Validation plan** — how the change will be proven, including visual proofs for user-facing states.' || E'\n' ||
      '- **Risks & open questions.**' || E'\n'
    ),
    (
      2,
      'build',
      'Build',
      'Implement the approved plan, validate it, and open a review-ready PR for human sign-off.',
      'Implement: {{session.title}}' || E'\n\n' ||
      '## User Request' || E'\n\n' ||
      '{{session.prompt}}' || E'\n\n' ||
      '{{#if artifact.previousStages.plan}}## Approved Plan' || E'\n\n' ||
      '{{artifact.previousStages.plan}}' || E'\n{{/if}}' || E'\n\n' ||
      '{{#if attempt.feedback}}## Previous Feedback (Attempt {{attempt.number}})' || E'\n\n' ||
      '{{attempt.feedback}}' || E'\n{{/if}}' || E'\n\n' ||
      '## Instructions' || E'\n\n' ||
      'Implement the change against the approved plan and validate it, leaving review-ready commits on the attempt branch. Read the codebase first and follow existing patterns. Work in small, focused commits.' || E'\n\n' ||
      '- **Sync first.** Before you start, sync the branch with the repository''s default branch and resolve any conflicts. Never finish with unresolved conflicts.' || E'\n' ||
      '- **Pick up prior work.** If the branch already has commits from an earlier attempt, reconcile against them — build on what is there and address the feedback specifically rather than redoing committed work.' || E'\n' ||
      '- **Reproduction first.** Confirm the current behavior from the plan''s reproduction signal before changing code.' || E'\n' ||
      '- **Validation is mandatory.** Satisfy every acceptance-criteria and validation item from the plan. Prefer targeted proof that exercises the change; re-run until green before you finish.' || E'\n' ||
      '- **User-facing changes.** Capture full-page visual proofs of every state worth reviewing (happy path, loading, error, empty, mobile, hover). Declare each capture as a `kind: "screenshot"` report in this run''s validation plan and write the PNG into the fresh `$WALLIE_EVIDENCE_DIR`. Wallie sanitizes and retains the proof privately and links it from the pull request and Review Workbench. Never commit screenshots, create screenshot commits, or edit the pull request yourself.' || E'\n' ||
      '- **Leave publication to Wallie.** Do not push branches or edit pull requests. Wallie''s trusted publisher updates the session branch and the managed pull request summary after the run.' || E'\n' ||
      '- **Stop when the work is ready.** Report what changed and the validation results, then return. Do not self-review the PR, wait for automated-review feedback, sweep reviewer comments, or merge the PR.' || E'\n'
    );
$$;

create or replace function internal.default_pipeline_operating_rules()
returns text
language sql
immutable
set search_path = ''
as $$
  select
    '## Operating rules' || E'\n\n' ||
    'You are running unattended inside an automated pipeline. These rules apply at every stage.' || E'\n\n' ||
    '- **Autonomous.** Never ask a human for follow-up or wait for input. Only stop early for a true external blocker — missing non-GitHub auth, secrets, or tools you cannot work around. Report it plainly: what is missing, why it blocks, and the exact action to unblock.' || E'\n' ||
    '- **Stay in scope.** Work only in the provided repository and follow its existing patterns (read its AGENTS.md / CLAUDE.md first). Do not expand the change beyond what this session asks; file any out-of-scope improvement as a separate follow-up.' || E'\n' ||
    '- **Git safety.** Never use --no-verify, git reset --hard, or git clean -f unless explicitly asked. Never push or force-push. Never run broad process kills (pkill -f, killall, loose pgrep -f) — you share the host; scope cleanup to a specific port or process.' || E'\n' ||
    '- **Visual proof hygiene.** Visual proofs are proof artifacts only and must never be part of the final PR diff. For user-facing changes, capture full-page PNGs through the run validation plan (`kind: "screenshot"` reports written to `$WALLIE_EVIDENCE_DIR`). Wallie sanitizes and retains them privately and links them from the pull request. Do not commit screenshots, create screenshot commits, run `git revert`, or edit pull requests yourself.' || E'\n' ||
    '- **Leave no residue.** Anything you create in external systems while validating (tracker issues/comments, rows in shared databases) must be removed before you finish. End state = start state plus only the artifacts that belong to this change.' || E'\n' ||
    '- **Report honestly.** Your final summary states what you actually did and any blockers — no "next steps for the user," no unverified claims. If validation failed, say so with the evidence.' || E'\n';
$$;

-- Keep the operating-rules column default aligned for new pipelines.
alter table public.pipelines
  alter column operating_rules_md set default internal.default_pipeline_operating_rules();

update public.pipeline_stages as stage
set prompt_template_md = (
  select new_default.prompt_template_md
  from internal.default_pipeline_stages() as new_default
  where new_default.slug = 'build'
)
from previous_default_prompts as previous
where stage.slug = 'build'
  and stage.prompt_template_md = previous.build_prompt_template_md;

update public.pipelines as pipeline
set operating_rules_md = internal.default_pipeline_operating_rules()
from previous_default_prompts as previous
where pipeline.operating_rules_md = previous.operating_rules_md;

drop table previous_default_prompts;
