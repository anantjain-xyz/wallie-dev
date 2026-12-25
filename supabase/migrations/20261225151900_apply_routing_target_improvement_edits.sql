-- Migration: apply_routing_target_improvement_edits
--
-- `internal.apply_factory_improvement_edits` checked a routing_target edit for
-- unknown fields with `edit->'to' - array[...]`. `-` binds tighter than `->`, so
-- Postgres read 'to' as a JSON value and raised 22P02 for every such edit, which
-- the API returned as a 500.
--
-- The operand now has parentheses. The body is otherwise unchanged.

set lock_timeout = '5s';

CREATE OR REPLACE FUNCTION internal.apply_factory_improvement_edits(p_workspace_id uuid, p_factory_id uuid, p_base jsonb, p_grant jsonb, p_edits jsonb, p_candidate jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  edit jsonb;
  edit_kind text;
  target_id text;
  from_id text;
  to_id text;
  target_key text;
  targets text[] := '{}';
  allowed_fields text[];
  current_value jsonb;
  field_name text;
  scope_name text;
  snapshot jsonb;
  ref_position bigint;
  ref_index integer;
  expected jsonb := p_base;
begin
  for edit in select value from jsonb_array_elements(p_edits) loop
    edit_kind := edit->>'kind';
    case edit_kind
      when 'stage_prompt' then
        target_id := edit->>'stageId';
        allowed_fields := array['kind','stageId','expectedPromptSha256','promptTemplateMd'];
      when 'agent_prompt' then
        target_id := edit->>'agentId';
        allowed_fields := array['kind','agentId','fromRevisionId','toRevisionId'];
      when 'skill_revision' then
        target_id := edit->>'skillId';
        allowed_fields := array['kind','skillId','fromRevisionId','toRevisionId'];
      when 'scorer_revision' then
        target_id := edit->>'scorerId';
        allowed_fields := array['kind','scorerId','fromRevisionId','toRevisionId'];
      when 'workflow_order' then
        target_id := 'workflow';
        allowed_fields := array['kind','fromStageIds','toStageIds'];
      when 'routing_target' then
        target_id := edit->>'ruleId';
        allowed_fields := array['kind','ruleId','from','to'];
      else raise exception 'Unsupported factory improvement edit.' using errcode = 'PT422';
    end case;
    target_key := edit_kind || '/' || target_id;
    if jsonb_typeof(edit) is distinct from 'object' or not edit ?& allowed_fields
      or edit - allowed_fields <> '{}' or target_key is null or target_key = any(targets)
      or (edit_kind <> 'workflow_order' and (target_id !~ '^[0-9a-f-]{36}$'
        or not coalesce(pg_input_is_valid(target_id, 'uuid'), false))) then
      raise exception 'Invalid or duplicate factory improvement edit.' using errcode = 'PT422';
    end if;
    targets := array_append(targets, target_key);
    from_id := edit->>'fromRevisionId';
    to_id := edit->>'toRevisionId';
    if edit_kind in ('agent_prompt','skill_revision','scorer_revision') and (
      not coalesce(pg_input_is_valid(from_id, 'uuid'), false) or not coalesce(pg_input_is_valid(to_id, 'uuid'), false)
      or from_id !~ '^[0-9a-f-]{36}$' or to_id !~ '^[0-9a-f-]{36}$' or from_id = to_id
    ) then raise exception 'A distinct existing revision is required.' using errcode = 'PT422'; end if;

    case edit_kind
      when 'stage_prompt' then
        select stage.value, stage.position into current_value, ref_position
        from jsonb_array_elements(expected->'stages') with ordinality stage(value,position)
        where stage.value->>'id' = target_id;
        if current_value is null or not (p_grant->'stageIds' ? target_id)
          or edit->>'expectedPromptSha256' is distinct from
            encode(sha256(convert_to(current_value->>'promptTemplateMd', 'UTF8')), 'hex')
          or jsonb_typeof(edit->'promptTemplateMd') is distinct from 'string'
          or char_length(edit->>'promptTemplateMd') > 20000
          or current_value->'promptTemplateMd' = edit->'promptTemplateMd' then
          raise exception 'Stage prompt edit is outside the cited scope or pinned prompt.' using errcode = 'PT422';
        end if;
        expected := jsonb_set(expected, array['stages',(ref_position - 1)::text,'promptTemplateMd'], edit->'promptTemplateMd');

      when 'agent_prompt' then
        if not (p_grant->'agentIds' ? target_id)
          or expected#>>'{implementationAgent,agentId}' is distinct from target_id
          or expected#>>'{implementationAgent,promptRevisionId}' is distinct from from_id then
          raise exception 'Agent prompt edit is outside the cited scope or pinned prompt.' using errcode = 'PT422';
        end if;
        if p_candidate is not null then
          select jsonb_build_object('agentId', revision.agent_id, 'promptRevisionId', revision.id,
            'promptMd', revision.prompt_md, 'promptSha256', revision.prompt_sha256) into snapshot
          from public.factory_agent_prompt_revisions revision
          where (revision.workspace_id, revision.factory_id, revision.agent_id, revision.id) =
            (p_workspace_id, p_factory_id, target_id::uuid, to_id::uuid);
          if snapshot is null then raise exception 'Replacement agent prompt is unavailable.' using errcode = 'PT422'; end if;
          expected := jsonb_set(expected, '{implementationAgent}', snapshot);
        end if;

      when 'skill_revision', 'scorer_revision' then
        field_name := case edit_kind when 'skill_revision' then 'skillIds' else 'scorerRevisionIds' end;
        scope_name := case edit_kind when 'skill_revision' then 'skillRevisionIds' else 'scorerRevisionIds' end;
        if not (p_grant->scope_name ? from_id) or not coalesce(expected->field_name ? from_id, false)
          or expected->field_name ? to_id then
          raise exception 'Revision edit is outside the cited scope or pinned revision.' using errcode = 'PT422';
        end if;
        if p_candidate is not null and edit_kind = 'skill_revision' then
          if (select count(*) from (
            select revision.id from public.factory_skill_revisions revision
            where (revision.workspace_id, revision.factory_id, revision.skill_id) =
              (p_workspace_id, p_factory_id, target_id::uuid) and revision.id in (from_id::uuid, to_id::uuid)
              and (revision.id = from_id::uuid or revision.revoked_at is null)
            order by revision.id for share
          ) locked) <> 2 then
            raise exception 'Replacement skill revision is unavailable.' using errcode = 'PT422';
          end if;
        elsif p_candidate is not null and (select count(*) from public.factory_scorer_revisions revision
            where (revision.workspace_id, revision.factory_id, revision.scorer_id) =
              (p_workspace_id, p_factory_id, target_id::uuid) and revision.id in (from_id::uuid, to_id::uuid)) <> 2 then
          raise exception 'Replacement scorer revision is unavailable.' using errcode = 'PT422';
        end if;
        select jsonb_agg(ids.id order by ids.id) into snapshot from (
          select case when value = from_id then to_id else value end id
          from jsonb_array_elements_text(expected->field_name)
        ) ids;
        expected := jsonb_set(expected, array[field_name], snapshot);

      when 'workflow_order' then
        select jsonb_agg(stage.value->'id' order by stage.position) into current_value
        from jsonb_array_elements(p_base->'stages') with ordinality stage(value,position);
        if jsonb_typeof(edit->'toStageIds') is distinct from 'array' or current_value is null
          or edit->'fromStageIds' is distinct from current_value or edit->'toStageIds' = current_value then
          raise exception 'Stage ordering must start from the pinned workflow.' using errcode = 'PT422';
        end if;
        if jsonb_array_length(edit->'toStageIds') > 200
          or jsonb_array_length(edit->'toStageIds') <> jsonb_array_length(current_value)
          or not (current_value @> (edit->'toStageIds') and (edit->'toStageIds') @> current_value)
          or exists (
            select 1 from jsonb_array_elements_text(edit->'toStageIds') with ordinality stage(id,position)
            where current_value->>((stage.position - 1)::integer) <> stage.id and not (p_grant->'stageIds' ? stage.id)
          ) then raise exception 'Workflow changes may reorder only cited stages.' using errcode = 'PT422'; end if;
        select jsonb_agg(stage.value order by ordered.position) into snapshot
        from jsonb_array_elements_text(edit->'toStageIds') with ordinality ordered(id,position)
        join jsonb_array_elements(expected->'stages') stage(value) on stage.value->>'id' = ordered.id;
        expected := jsonb_set(expected, '{stages}', snapshot);

      when 'routing_target' then
        select rule.value, rule.position into current_value, ref_position
        from jsonb_array_elements(expected#>'{modelRouting,rules}') with ordinality rule(value,position)
        where rule.value->>'id' = target_id;
        if current_value is null or not (p_grant->'routingRuleIds' ? target_id)
          or current_value->'configuration' is distinct from edit->'from' or edit->'from' = edit->'to'
          or jsonb_typeof(edit->'to') is distinct from 'object'
          or not (edit->'to' ?& array['agentId','definitionRevisionId','experimentId','qualificationId',
            'modelKey','harness','workerRuntime'])
          or (edit->'to') - array['agentId','definitionRevisionId','experimentId','qualificationId',
            'scorerRevisionId','modelKey','harness','workerRuntime'] <> '{}'
          or edit#>>'{to,agentId}' is distinct from current_value#>>'{configuration,agentId}'
          or exists (select 1 from jsonb_each(edit->'to') entry
            where jsonb_typeof(entry.value) is distinct from 'string') then
          raise exception 'Routing edit is outside the cited scope or pinned configuration.' using errcode = 'PT422';
        end if;
        expected := jsonb_set(expected, array['modelRouting','rules',(ref_position - 1)::text,'configuration'], edit->'to');
    end case;
  end loop;

  if p_candidate is not null then
    -- The compiler resolves template references. The write fence independently
    -- checks that references can change only on the edited stage and that every
    -- reference resolves to a distinct earlier stage in the exact workflow.
    for current_value, ref_index in
      select stage.value, (stage.position - 1)::integer
      from jsonb_array_elements(expected->'stages') with ordinality stage(value,position)
    loop
      snapshot := case when ('stage_prompt/' || (current_value->>'id')) = any(targets)
        then p_candidate->'stages'->ref_index->'previousStageIds' else current_value->'previousStageIds' end;
      if jsonb_typeof(snapshot) is distinct from 'array' then
        raise exception 'Compiled stage predecessors must be an array.' using errcode = 'PT422';
      end if;
      if jsonb_array_length(snapshot) <> (
        select count(distinct stage.value->>'id')
        from jsonb_array_elements(expected->'stages') with ordinality stage(value, position)
        where stage.position <= ref_index and snapshot ? (stage.value->>'id')
      ) then raise exception 'Compiled stage prompt has an unavailable predecessor.' using errcode = 'PT422';
      end if;
      expected := jsonb_set(expected, array['stages',ref_index::text,'previousStageIds'], snapshot);
    end loop;
  end if;
  return expected;
end;
$function$;
