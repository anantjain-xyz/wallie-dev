-- Migration: offer_current_builtin_skills
--
-- A factory got Wallie's built-in skills once, when it was created. When the
-- text of a skill was corrected later, factories that existed kept the old text
-- and nothing offered them the new one: a factory from before 20261225152100
-- still tells agents to install Playwright into the checkout.
--
-- internal.provision_factory_builtin_skills() now also appends the current text
-- as the next revision of a built-in skill the factory never edited, so a
-- migration that changes the text can call it for every factory, as this one
-- does. The skill texts are the ones from 20261225152100, unchanged.
--
-- A skill whose newest revision is manual or from a repository was edited and is
-- left alone. No existing revision, definition or session changes: they name
-- exact revision ids, and a manager moves a definition to the new revision.

set lock_timeout = '5s';

create or replace function internal.provision_factory_builtin_skills(p_workspace_id uuid, p_factory_id uuid) RETURNS void
    LANGUAGE sql
    SET search_path TO ''
    AS $_$
  -- Take turns with a manager who is saving a revision. The next statement then
  -- reads what that manager saved.
  select 1 from public.factories
  where (workspace_id, id) = (p_workspace_id, p_factory_id) for no key update;

  with catalog(slug, source_ref, content_md) as (values
    ('workpad', 'wallie-onboarding/v8/.agents/skills/workpad/SKILL.md', $skill$---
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
    ('pull', 'wallie-onboarding/v8/.agents/skills/pull/SKILL.md', $skill$---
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
    ('commit', 'wallie-onboarding/v8/.agents/skills/commit/SKILL.md', $skill$---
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
    ('screenshot', 'wallie-onboarding/v8/.agents/skills/screenshot/SKILL.md', $skill$---
name: screenshot
description: Capture Playwright proof screenshots for user-facing changes.
---

# Screenshot

Use repo-local Playwright or install it outside the checkout when the repo does not provide it.

Preferred flow:
- Start the app locally using the repo's normal dev or preview command.
- If Playwright is missing, install it outside the checkout during the implementation turn with `npm install --prefix /tmp/wallie-playwright --no-package-lock --no-save playwright` and `/tmp/wallie-playwright/node_modules/.bin/playwright install chromium`. Run CommonJS capture scripts with `NODE_PATH=/tmp/wallie-playwright/node_modules`. Never install it into the checkout: that can fail when the repo uses another package manager.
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
  ), next_revisions as (
    select id as skill_id, slug, 1 as revision_number from created_skills
    union all
    select skill.id, skill.slug, latest.revision_number + 1
    from catalog
    join public.factory_skills skill
      on (skill.workspace_id, skill.factory_id, skill.slug) = (p_workspace_id, p_factory_id, catalog.slug)
    cross join lateral (
      select revision.revision_number, revision.source_kind, revision.content_md
      from public.factory_skill_revisions revision
      where revision.skill_id = skill.id
      order by revision.revision_number desc limit 1
    ) latest
    where latest.source_kind = 'wallie_builtin' and latest.content_md <> catalog.content_md
  )
  insert into public.factory_skill_revisions(
    workspace_id, factory_id, skill_id, revision_number, content_md, content_sha256, source_kind, source_ref
  )
  select p_workspace_id, p_factory_id, next.skill_id, next.revision_number, catalog.content_md,
    encode(sha256(convert_to(catalog.content_md, 'UTF8')), 'hex'), 'wallie_builtin', catalog.source_ref
  from next_revisions next join catalog using (slug);
$_$;

-- One factory that cannot be locked undoes this for all of them. A request through
-- the API ends after at most 8 seconds (its statement_timeout), so wait longer than
-- that for a manager who is saving a skill.
set lock_timeout = '10s';

select internal.provision_factory_builtin_skills(workspace_id, id)
from public.factories
order by workspace_id, id;
