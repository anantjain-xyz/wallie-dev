-- Migration: retire_factory_builtin_onboarding_skills
--
-- Repository onboarding skill version 7 retired the `push`, `pr-feedback`, and
-- `land` skills: they told agents to push, create and edit pull requests, reply
-- on review threads, and squash-merge, which Wallie's trusted publisher now
-- owns and every stage prompt forbids. The same version rewrote `pull`,
-- `commit`, and `screenshot` to drop their push, landing, and screenshot-commit
-- directives. Factory built-in skills still carried the onboarding v5 snapshot
-- from 20261118052309_version_factory_skills.sql, so every new factory (and so
-- the default factory of every new workspace) was provisioned with all seven.
--
-- From now on internal.provision_factory_builtin_skills() provisions exactly
-- DEFAULT_WALLIE_SKILLS from src/lib/repo-onboarding/skills.ts at
-- CURRENT_WALLIE_SKILL_VERSION 7, byte for byte: `workpad`, `pull`, `commit`,
-- and `screenshot`. src/lib/repo-onboarding/factory-builtin-skills.test.ts
-- fails when the two drift. A later skill version replaces this function in a
-- new migration; never edit these bytes.
--
-- Existing rows are untouched. Factories created before this migration keep
-- their seven v5 built-in skills, including the retired three:
-- factory_skills and factory_skill_revisions are append-only history, a factory
-- definition can pin any of those revision IDs, and revoking a pinned revision
-- would block activation and session admission for that definition. As with
-- repository onboarding, where the version bump changes no repository by
-- itself, a factory manager retires them explicitly: remove the skill from the
-- definition, then revoke its revision (public.revoke_factory_skill_revision).

set lock_timeout = '5s';

create or replace function internal.provision_factory_builtin_skills(p_workspace_id uuid, p_factory_id uuid)
returns void language sql security invoker set search_path = '' as $$
  with catalog(slug, source_ref, content_md) as (values
    ('workpad', 'wallie-onboarding/v7/.agents/skills/workpad/SKILL.md', $skill$---
name: workpad
description: Manage the single Wallie Workpad comment on a Linear issue.
---

# Workpad

Use the Wallie Workpad as the issue's durable plan, acceptance, validation, and notes record.

Rules:
- Keep one workpad comment per Linear issue. Find the existing `## Wallie Workpad` comment before creating a new one.
- Update the workpad in place. If the Linear tool cannot edit in place, use the Linear GraphQL `commentUpdate` mutation.
- Do not put the PR URL in the workpad; attach it to the Linear issue.
- For rework, reset the existing workpad body in place rather than deleting it.

Minimum sections:
- `### Plan`
- `### Acceptance Criteria`
- `### Validation`
- `### Notes`
$skill$),
    ('pull', 'wallie-onboarding/v7/.agents/skills/pull/SKILL.md', $skill$---
name: pull
description: Merge origin/main into the working branch and resolve conflicts.
---

# Pull

Use this before implementation and whenever the working branch must be reconciled with `origin/main`.

Steps:
- Ensure the working tree is clean or intentionally stashed.
- Run `git fetch origin`.
- Merge `origin/main` with `git -c merge.conflictstyle=zdiff3 merge origin/main`.
- Resolve conflicts by preserving the intent of both sides.
- Run the repo's required validation after the merge.
- Never use `git reset --hard`, `git clean -f`, or force push to escape conflicts.
$skill$),
    ('commit', 'wallie-onboarding/v7/.agents/skills/commit/SKILL.md', $skill$---
name: commit
description: Create a well-scoped git commit from the intended changes.
---

# Commit

Steps:
- Inspect `git status`, `git diff`, and `git diff --staged`.
- Stage only intended paths by name.
- Keep generated artifacts, logs, credentials, and screenshots out of commits.
- Match the repository's commit-message style.
- Use `git commit -F <file>` for multi-line messages.
- Preserve Wallie's configured Git author and committer. Do not change `user.name` / `user.email`, use per-command identity config, pass `--author`, set `GIT_AUTHOR_*` or `GIT_COMMITTER_*`, or add `Co-authored-by` trailers.
- Do not bypass hooks with `--no-verify`.
- Leave commits on the branch Wallie checked out. Wallie's trusted publisher captures them after the run and updates the branch and pull request.
$skill$),
    ('screenshot', 'wallie-onboarding/v7/.agents/skills/screenshot/SKILL.md', $skill$---
name: screenshot
description: Capture Playwright proof screenshots for user-facing changes.
---

# Screenshot

Use repo-local Playwright or install it in the working copy when the repo does not provide it.

Preferred flow:
- Start the app locally using the repo's normal dev or preview command.
- If Playwright is missing, install it during the implementation turn with `npm install --no-save playwright` and `npx playwright install chromium`.
- Capture full-page screenshots for every reviewer-relevant state: happy path, loading, error, empty, mobile, and hover when applicable.
- Do not commit screenshots and do not create temporary screenshot commits. Wallie's trusted publisher retains private visual proofs and links them from the pull request.
- Declare each capture as a screenshot report in this run's validation plan, for example `{"key":"desktop-ready","path":"desktop-ready.png","required":false,"kind":"screenshot"}`.
- Write each PNG into the fresh `$WALLIE_EVIDENCE_DIR` supplied to that validation command. Keep capture commands fast and bounded; the validation window is shared.
- Do not push branches, edit pull request descriptions, or run `gh pr edit`. Wallie publishes the managed PR summary and visual proof links after the run.

Do not rely on a Playwright MCP server being present in Wallie cloud runs.
$skill$)
  ), created_skills as (
    insert into public.factory_skills(workspace_id, factory_id, name, slug)
    select p_workspace_id, p_factory_id, initcap(replace(slug, '-', ' ')), slug
    from catalog
    on conflict (workspace_id, factory_id, slug) do nothing
    returning id, slug
  )
  insert into public.factory_skill_revisions(
    workspace_id, factory_id, skill_id, revision_number, content_md, content_sha256, source_kind, source_ref
  )
  select p_workspace_id, p_factory_id, created.id, 1, catalog.content_md,
    encode(sha256(convert_to(catalog.content_md, 'UTF8')), 'hex'), 'wallie_builtin', catalog.source_ref
  from created_skills created join catalog using (slug);
$$;
revoke all on function internal.provision_factory_builtin_skills(uuid, uuid)
  from public, anon, authenticated, service_role;
