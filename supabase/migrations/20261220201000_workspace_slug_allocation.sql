-- Migration: workspace_slug_allocation
--
-- Workspace addresses are allocated in one place, and the create form can show
-- the address a workspace will really get before it is created.
--
-- Before: create_workspace checked for a free slug and then inserted it. Two
-- concurrent creates for the same name could both pick the same candidate; the
-- loser failed on workspaces_slug_key and the request returned a 500. A slug
-- derived from a long name was not capped, so it could exceed 63 characters.
--
-- After:
--   * internal.next_available_workspace_slug(base) slugifies base (falling back
--     to 'workspace'), caps it at 63 characters, and returns the first free
--     candidate of base, base-1, base-2, ...; the base is shortened so a
--     suffixed candidate stays within 63 characters.
--   * create_workspace allocates through it and retries the insert when a
--     concurrent create takes the candidate first (unique_violation on
--     workspaces_slug_key). After five attempts it re-raises the violation.
--     The rest of its body is unchanged from the baseline.
--   * public.preview_workspace_slug(requested_slug) lets a signed-in user see
--     the address a create would allocate right now. It accepts only a valid
--     address (at most 63 characters) and returns only the resolved slug.

set lock_timeout = '5s';

create function internal.next_available_workspace_slug(base text)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  root text := internal.slugify_workspace_value(base);
  candidate text;
  suffix_text text;
  suffix integer := 0;
begin
  if root = '' then
    root := 'workspace';
  end if;
  root := rtrim(left(root, 63), '-');
  candidate := root;

  while exists (
    select 1
    from public.workspaces workspace_record
    where workspace_record.slug = candidate
  ) loop
    suffix := suffix + 1;
    suffix_text := '-' || suffix;
    candidate := rtrim(left(root, 63 - char_length(suffix_text)), '-') || suffix_text;
  end loop;

  return candidate;
end;
$$;

revoke all on function internal.next_available_workspace_slug(text) from public, anon, authenticated;
grant execute on function internal.next_available_workspace_slug(text) to service_role;

create or replace function public.create_workspace(
  actor_user_id uuid,
  workspace_name text,
  requested_slug text default null::text,
  actor_email text default null::text,
  actor_full_name text default null::text,
  actor_avatar_url text default null::text
)
returns public.workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_slug text;
  candidate_slug text;
  attempt integer := 0;
  violated_constraint text;
  created_workspace public.workspaces%rowtype;
  profile_row public.profiles%rowtype;
  default_pipeline_id uuid;
begin
  if actor_user_id is null then
    raise exception 'Authenticated user required to create a workspace'
      using errcode = '42501';
  end if;

  workspace_name := btrim(coalesce(workspace_name, ''));

  if workspace_name = '' then
    raise exception 'workspace_name is required'
      using errcode = '22023';
  end if;

  base_slug := coalesce(nullif(btrim(requested_slug), ''), workspace_name);

  select *
  into profile_row
  from public.profiles profile_record
  where profile_record.id = actor_user_id;

  -- A concurrent create can take the free candidate between the check and the
  -- insert; allocate again from a fresh snapshot instead of failing.
  loop
    attempt := attempt + 1;
    candidate_slug := internal.next_available_workspace_slug(base_slug);

    begin
      insert into public.workspaces (
        slug,
        name,
        created_by
      )
      values (
        candidate_slug,
        workspace_name,
        actor_user_id
      )
      returning *
      into created_workspace;

      exit;
    exception
      when unique_violation then
        get stacked diagnostics violated_constraint = constraint_name;
        if violated_constraint is distinct from 'workspaces_slug_key' or attempt >= 5 then
          raise;
        end if;
    end;
  end loop;

  insert into public.workspace_members (
    workspace_id,
    user_id,
    kind,
    role,
    email,
    full_name,
    avatar_url
  )
  values (
    created_workspace.id,
    actor_user_id,
    'human',
    'owner',
    coalesce(profile_row.primary_email, nullif(actor_email, '')),
    coalesce(profile_row.full_name, nullif(actor_full_name, '')),
    coalesce(profile_row.avatar_url, nullif(actor_avatar_url, ''))
  );

  insert into public.workspace_members (
    workspace_id,
    kind,
    role,
    username,
    full_name
  )
  values (
    created_workspace.id,
    'system',
    'agent',
    'wallie',
    'Wallie'
  );

  insert into internal.workspace_issue_counters (
    workspace_id,
    last_issue_number
  )
  values (
    created_workspace.id,
    0
  )
  on conflict (workspace_id) do nothing;

  -- Seed the default pipeline so new workspaces have a working flow without
  -- needing to open settings first. Owners can edit/replace it from the UI.
  insert into public.pipelines (workspace_id, name, is_default)
  values (created_workspace.id, 'Default', true)
  returning id into default_pipeline_id;

  insert into public.pipeline_stages (
    pipeline_id, workspace_id, position, slug, name, description, prompt_template_md
  )
  select
    default_pipeline_id,
    created_workspace.id,
    s.stage_position,
    s.slug,
    s.name,
    s.description,
    s.prompt_template_md
  from internal.default_pipeline_stages() s;

  insert into public.workspace_onboarding (workspace_id)
  values (created_workspace.id);

  return created_workspace;
end;
$$;

create function public.preview_workspace_slug(requested_slug text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to preview a workspace address'
      using errcode = '42501';
  end if;

  if requested_slug is null
    or char_length(requested_slug) > 63
    or requested_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    raise exception 'requested_slug must be a workspace address'
      using errcode = '22023';
  end if;

  return internal.next_available_workspace_slug(requested_slug);
end;
$$;

comment on function public.preview_workspace_slug(text) is
  'The address create_workspace would allocate for requested_slug right now. Signed-in users only; reveals only the resolved slug.';

revoke all on function public.preview_workspace_slug(text) from public, anon;
grant execute on function public.preview_workspace_slug(text) to authenticated, service_role;
