-- Route visual proofs through the run validation plan instead of temporary
-- screenshot commits. Runtime prompt policy covers customized pipelines; this
-- migration upgrades only the exact prior default strings.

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
      'Implement the change against the approved plan, validate it, and publish a review-ready pull request. Read the codebase first and follow existing patterns. Work in small, focused commits.' || E'\n\n' ||
      '- **Sync first.** Before you start, sync the branch with the repository''s default branch and resolve any conflicts. Never publish on top of a conflicted branch.' || E'\n' ||
      '- **Pick up prior work.** If the branch already has commits from an earlier attempt, reconcile against them — build on what is there and address the feedback specifically rather than redoing committed work.' || E'\n' ||
      '- **Reproduction first.** Confirm the current behavior from the plan''s reproduction signal before changing code.' || E'\n' ||
      '- **Validation is mandatory.** Satisfy every acceptance-criteria and validation item from the plan. Prefer targeted proof that exercises the change; re-run until green before publishing.' || E'\n' ||
      '- **User-facing changes.** Capture full-page visual proofs of every state worth reviewing (happy path, loading, error, empty, mobile, hover). Declare each capture as a `kind: "screenshot"` report in this run''s validation plan and write the PNG into the fresh `$WALLIE_EVIDENCE_DIR`. Wallie sanitizes and retains the proof privately and links it from the pull request and Review Workbench. Never commit screenshots, create screenshot commits, or edit the pull request yourself.' || E'\n' ||
      '- **Leave publication to Wallie.** Do not push branches or edit pull requests. Wallie''s trusted publisher updates the session branch and the managed pull request summary after the run.' || E'\n' ||
      '- **Stop after publication.** Report the PR and current check state, then return. Do not self-review the PR, wait for automated-review feedback, sweep reviewer comments, or merge the PR.' || E'\n'
    );
$$;

-- Keep the operating-rules column default aligned for new pipelines.
alter table public.pipelines
  alter column operating_rules_md set default internal.default_pipeline_operating_rules();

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
    '- **Git safety.** Never use --no-verify, git reset --hard, git push --force / --force-with-lease, or git clean -f unless explicitly asked. Never run broad process kills (pkill -f, killall, loose pgrep -f) — you share the host; scope cleanup to a specific port or process.' || E'\n' ||
    '- **Visual proof hygiene.** Visual proofs are proof artifacts only and must never be part of the final PR diff. For user-facing changes, capture full-page PNGs through the run validation plan (`kind: "screenshot"` reports written to `$WALLIE_EVIDENCE_DIR`). Wallie sanitizes and retains them privately and links them from the pull request. Do not commit screenshots, create screenshot commits, run `git revert`, or edit pull requests yourself.' || E'\n' ||
    '- **Leave no residue.** Anything you create in external systems while validating (tracker issues/comments, scratch branches or draft PRs, rows in shared databases) must be removed before you finish. End state = start state plus only the artifacts that belong to this change.' || E'\n' ||
    '- **Report honestly.** Your final summary states what you actually did and any blockers — no "next steps for the user," no unverified claims. If validation failed, say so with the evidence.' || E'\n';
$$;

with previous_default_build_prompt(value) as (
  select
      'Implement: {{session.title}}' || E'\n\n' ||
      '## User Request' || E'\n\n' ||
      '{{session.prompt}}' || E'\n\n' ||
      '{{#if artifact.previousStages.plan}}## Approved Plan' || E'\n\n' ||
      '{{artifact.previousStages.plan}}' || E'\n{{/if}}' || E'\n\n' ||
      '{{#if attempt.feedback}}## Previous Feedback (Attempt {{attempt.number}})' || E'\n\n' ||
      '{{attempt.feedback}}' || E'\n{{/if}}' || E'\n\n' ||
      '## Instructions' || E'\n\n' ||
      'Implement the change against the approved plan, validate it, and publish a review-ready pull request. Read the codebase first and follow existing patterns. Work in small, focused commits.' || E'\n\n' ||
      '- **Sync first.** Before you start, sync the branch with the repository''s default branch and resolve any conflicts. Never publish on top of a conflicted branch.' || E'\n' ||
      '- **Pick up prior work.** If the branch already has commits from an earlier attempt, reconcile against them — build on what is there and address the feedback specifically rather than redoing committed work.' || E'\n' ||
      '- **Reproduction first.** Confirm the current behavior from the plan''s reproduction signal before changing code.' || E'\n' ||
      '- **Validation is mandatory.** Satisfy every acceptance-criteria and validation item from the plan. Prefer targeted proof that exercises the change; re-run until green before publishing.' || E'\n' ||
      '- **User-facing changes.** Capture full-page screenshots of every state worth reviewing (happy path, loading, error, empty, mobile, hover). If screenshot proof is needed in the PR description, create a screenshot-only commit, add one screenshot proof commit link (`https://github.com/<owner>/<repo>/commit/<screenshot-commit-sha>`), then immediately revert it with `git revert <screenshot-commit-sha>` and push the revert before final review. Do not list or embed each screenshot file; screenshots must never be part of the final PR diff.' || E'\n' ||
      '- **Open the pull request.** Summarize the diff shape, the commits, and the validation evidence produced.' || E'\n' ||
      '- **Stop after publication.** Report the PR and current check state, then return. Do not self-review the PR, wait for automated-review feedback, sweep reviewer comments, or merge the PR.' || E'\n'
),
new_default_build_prompt(value) as (
  select prompt_template_md
  from internal.default_pipeline_stages()
  where slug = 'build'
)
update public.pipeline_stages as stage
set prompt_template_md = new_default_build_prompt.value
from previous_default_build_prompt, new_default_build_prompt
where stage.slug = 'build'
  and stage.prompt_template_md = previous_default_build_prompt.value;

with previous_default(value) as (
  select
  '## Operating rules' || E'\n\n' ||
  'You are running unattended inside an automated pipeline. These rules apply at every stage.' || E'\n\n' ||
  '- **Autonomous.** Never ask a human for follow-up or wait for input. Only stop early for a true external blocker — missing non-GitHub auth, secrets, or tools you cannot work around. Report it plainly: what is missing, why it blocks, and the exact action to unblock.' || E'\n' ||
  '- **Stay in scope.** Work only in the provided repository and follow its existing patterns (read its AGENTS.md / CLAUDE.md first). Do not expand the change beyond what this session asks; file any out-of-scope improvement as a separate follow-up.' || E'\n' ||
  '- **Git safety.** Never use --no-verify, git reset --hard, git push --force / --force-with-lease, or git clean -f unless explicitly asked. Never run broad process kills (pkill -f, killall, loose pgrep -f) — you share the host; scope cleanup to a specific port or process.' || E'\n' ||
  '- **Screenshot hygiene.** Screenshots are proof artifacts only and must never be part of the final PR diff. If you need GitHub screenshot proof, create a screenshot-only commit, push it, add one screenshot proof commit link to the PR description, then immediately run `git revert <screenshot-commit-sha>` and push the revert before final review. Do not use `raw.githubusercontent.com` or `media.githubusercontent.com` screenshot embeds from repo commits in private repositories; they require auth or expiring tokens and render broken.' || E'\n' ||
  '- **Leave no residue.** Anything you create in external systems while validating (tracker issues/comments, scratch branches or draft PRs, rows in shared databases) must be removed before you finish. End state = start state plus only the artifacts that belong to this change.' || E'\n' ||
  '- **Report honestly.** Your final summary states what you actually did and any blockers — no "next steps for the user," no unverified claims. If validation failed, say so with the evidence.' || E'\n'
),
new_default(value) as (
  select internal.default_pipeline_operating_rules()
)
update public.pipelines as pipeline
set operating_rules_md = new_default.value
from previous_default, new_default
where pipeline.operating_rules_md = previous_default.value;
