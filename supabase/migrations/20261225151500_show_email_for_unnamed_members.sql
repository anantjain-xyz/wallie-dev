-- Migration: show_email_for_unnamed_members
--
-- A member may have only an email. `get_session_detail_page` then shows the
-- email, but improvement review events said "Member name unavailable" and the
-- bot spend table said "Unnamed member". They now share
-- `internal.workspace_member_label`: the full name, then the username, then the
-- email, each only when it is not blank.
--
-- Artifact review comments keep "Workspace member" for such a member: their
-- author label also goes into agent prompts, where an email does not belong. A
-- blank full name no longer leaves that label empty. Labels already stored on
-- comments are snapshots and stay as they are. The bodies are otherwise
-- unchanged.

set lock_timeout = '5s';

create function internal.workspace_member_label(member public.workspace_members) returns text
    language sql immutable
    set search_path to ''
    as $$
  select coalesce(nullif(btrim(member.full_name), ''), nullif(btrim(member.username), ''), nullif(btrim(member.email), ''))
$$;
comment on function internal.workspace_member_label(public.workspace_members) is
  'How a member is named to other members: full name, then username, then email. Null when all are blank.';
revoke all on function internal.workspace_member_label(public.workspace_members)
  from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.artifact_review_author_label(actor public.workspace_members)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(nullif(btrim(actor.full_name), ''), nullif(btrim(actor.username), ''), 'Workspace member')
$function$;

CREATE OR REPLACE FUNCTION internal.project_factory_improvement_review_event(event internal.factory_improvement_review_events)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object('id', event.id, 'version', event.version, 'action', event.action,
    'note', event.note, 'actorMemberId', event.actor_member_id, 'createdAt', event.created_at,
    'actorName', (select internal.workspace_member_label(member)
      from public.workspace_members member where (member.workspace_id, member.id) =
        (event.workspace_id, event.actor_member_id)))
$function$;

CREATE OR REPLACE FUNCTION internal.workspace_bot_spend_window(p_workspace_id uuid, p_window text, p_since timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with per_member as (
    select bot.owner_member_id as member_id,
      count(*) as model_calls, count(distinct call.bot_id) as bots,
      sum(call.input_tokens) as input_sum, count(call.input_tokens) as input_recorded,
      sum(call.output_tokens) as output_sum, count(call.output_tokens) as output_recorded,
      sum(call.cost_usd) as cost_sum, count(call.cost_usd) as cost_recorded
    from public.bot_model_calls call
    join public.bots bot on bot.id = call.bot_id and bot.workspace_id = call.workspace_id
    where call.workspace_id = p_workspace_id and call.created_at >= p_since
    group by bot.owner_member_id
  ), ranked as (
    select per_member.*, internal.workspace_member_label(member) as name, member.is_active,
      row_number() over (order by per_member.cost_sum desc nulls last, per_member.model_calls desc,
        per_member.member_id) as position
    from per_member
    join public.workspace_members member on member.id = per_member.member_id
      and member.workspace_id = p_workspace_id
  )
  select jsonb_build_object(
    'window', p_window,
    'since', p_since,
    'totals', jsonb_build_object(
      'members', count(*),
      'bots', coalesce(sum(ranked.bots), 0),
      'model_calls', coalesce(sum(ranked.model_calls), 0),
      'input_tokens', internal.bot_spend_axis(sum(ranked.input_sum), coalesce(sum(ranked.input_recorded), 0)::bigint,
        coalesce(sum(ranked.model_calls), 0)::bigint),
      'output_tokens', internal.bot_spend_axis(sum(ranked.output_sum),
        coalesce(sum(ranked.output_recorded), 0)::bigint, coalesce(sum(ranked.model_calls), 0)::bigint),
      'cost_usd', internal.bot_spend_axis(sum(ranked.cost_sum), coalesce(sum(ranked.cost_recorded), 0)::bigint,
        coalesce(sum(ranked.model_calls), 0)::bigint)
    ),
    'members', coalesce(jsonb_agg(jsonb_build_object(
        'member_id', ranked.member_id,
        'name', left(ranked.name, 200),
        'active', ranked.is_active,
        'bots', ranked.bots,
        'model_calls', ranked.model_calls,
        'input_tokens', internal.bot_spend_axis(ranked.input_sum, ranked.input_recorded, ranked.model_calls),
        'output_tokens', internal.bot_spend_axis(ranked.output_sum, ranked.output_recorded, ranked.model_calls),
        'cost_usd', internal.bot_spend_axis(ranked.cost_sum, ranked.cost_recorded, ranked.model_calls)
      ) order by ranked.position) filter (where ranked.position <= 100), '[]'::jsonb),
    'members_has_more', count(*) > 100
  )
  from ranked
$function$;
