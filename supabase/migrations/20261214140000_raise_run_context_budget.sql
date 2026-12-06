-- Raise the frozen run context budget from 32,768 to 131,072 estimated tokens.
-- One UTF-8 byte still counts as one estimated token, so the existing 128 KiB
-- byte limit now binds. Both validators are otherwise unchanged, and every
-- manifest accepted before remains valid. Apply before deploying the worker.
create or replace function internal.is_run_context_manifest(payload jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  required jsonb := payload->'required';
  documents jsonb := payload->'documents';
  conversation jsonb := payload->'conversation';
  budget jsonb := payload->'budget';
  item jsonb;
  path text;
  item_keys text[];
  required_keys text[] := '{}';
  source_ids text[] := '{}';
  last_sequence bigint := 0;
  used_bytes bigint := 0;
  uuid_pattern constant text := '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
begin
  if jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text) > 131072
    or not payload ?& array['version','required','documents','conversation','budget']
    or payload - array['version','required','documents','conversation','budget'] <> '{}'::jsonb
    or payload->'version' is distinct from '1'::jsonb
    or jsonb_typeof(required) is distinct from 'array' or jsonb_typeof(documents) is distinct from 'array'
    or jsonb_typeof(conversation) is distinct from 'object' or jsonb_typeof(budget) is distinct from 'object' then
    return false;
  end if;
  if jsonb_array_length(required) > 128 or jsonb_array_length(documents) > 8
    or not conversation ?& array['throughSequence','olderOmitted','messages']
    or conversation - array['throughSequence','olderOmitted','messages'] <> '{}'::jsonb
    or not internal.is_run_context_integer(conversation->'throughSequence', 0, 9007199254740991)
    or not internal.is_run_context_integer(conversation->'olderOmitted', 0, 9007199254740991)
    or jsonb_typeof(conversation->'messages') is distinct from 'array'
    or not budget ?& array['maxUtf8Bytes','maxEstimatedTokens','usedUtf8Bytes','estimatedTokens']
    or budget - array['maxUtf8Bytes','maxEstimatedTokens','usedUtf8Bytes','estimatedTokens'] <> '{}'::jsonb
    or not internal.is_run_context_integer(budget->'maxUtf8Bytes', 0, 131072)
    or not internal.is_run_context_integer(budget->'maxEstimatedTokens', 0, 131072)
    or not internal.is_run_context_integer(budget->'usedUtf8Bytes', 0, 131072)
    or not internal.is_run_context_integer(budget->'estimatedTokens', 0, 131072) then
    return false;
  end if;
  if jsonb_array_length(conversation->'messages') > 100
    or (conversation->>'olderOmitted')::bigint > (conversation->>'throughSequence')::bigint then
    return false;
  end if;

  item_keys := array['key','sha256','utf8Bytes'];
  for item in select value from jsonb_array_elements(required) loop
    if jsonb_typeof(item) is distinct from 'object' or not item ?& item_keys or item - item_keys <> '{}'::jsonb
      or jsonb_typeof(item->'key') is distinct from 'string' or length(item->>'key') > 512
      or item->>'key' !~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]*$'
      or item->>'key' = any(required_keys) or not internal.is_run_context_digest(item->'sha256')
      or not internal.is_run_context_integer(item->'utf8Bytes', 0, 131072) then return false; end if;
    required_keys := array_append(required_keys, item->>'key');
    used_bytes := used_bytes + (item->>'utf8Bytes')::bigint;
  end loop;

  for item in select value from jsonb_array_elements(documents) loop
    if jsonb_typeof(item) is distinct from 'object' then return false; end if;
    item_keys := array['sourceId','revisionId','status','reason'];
    if not item ?& item_keys
      or jsonb_typeof(item->'sourceId') is distinct from 'string' or item->>'sourceId' !~ uuid_pattern
      or jsonb_typeof(item->'revisionId') is distinct from 'string' or item->>'revisionId' !~ uuid_pattern
      or item->>'sourceId' = any(source_ids) or jsonb_typeof(item->'status') is distinct from 'string'
      or jsonb_typeof(item->'reason') is distinct from 'string' then return false; end if;
    source_ids := array_append(source_ids, item->>'sourceId');
    if item->>'status' = 'selected' then
      item_keys := item_keys || array['filePath','upstreamRevision','contentSha256','contentBytes','stale','sha256','utf8Bytes'];
      path := item->>'filePath';
      if not item ?& item_keys or item - item_keys <> '{}'::jsonb or item->>'reason' <> 'exact_revision'
        or jsonb_typeof(item->'filePath') is distinct from 'string' or octet_length(path) not between 1 and 512
        or path <> btrim(path) or path ~ '(^/|/$|//|[[:cntrl:]])' or path ~ '(^|/)[.]{1,2}(/|$)'
        or strpos(path, chr(92)) > 0 or cardinality(string_to_array(path, '/')) > 12 or path !~* '[.](md|markdown|txt)$'
        or jsonb_typeof(item->'upstreamRevision') is distinct from 'string' or item->>'upstreamRevision' !~ '^[a-f0-9]{40}$'
        or not internal.is_run_context_digest(item->'contentSha256') or not internal.is_run_context_digest(item->'sha256')
        or not internal.is_run_context_integer(item->'contentBytes', 0, 131072)
        or not internal.is_run_context_integer(item->'utf8Bytes', 0, 131072)
        or jsonb_typeof(item->'stale') is distinct from 'boolean' then return false; end if;
      used_bytes := used_bytes + (item->>'utf8Bytes')::bigint;
    elsif item - item_keys <> '{}'::jsonb or not (
        (item->>'status' = 'excluded' and item->>'reason' in ('not_selected','byte_limit','context_budget'))
        or (item->>'status' = 'unavailable' and item->>'reason' in ('missing_revision','source_unavailable','access_revoked',
          'revision_changed','upstream_deleted','upstream_unavailable','revision_mismatch'))
      ) then return false;
    end if;
  end loop;

  for item in select value from jsonb_array_elements(conversation->'messages') loop
    if jsonb_typeof(item) is distinct from 'object' or not internal.is_run_context_integer(item->'sequence',
      last_sequence + 1, (conversation->>'throughSequence')::bigint) then return false; end if;
    last_sequence := (item->>'sequence')::bigint;
    if item = jsonb_build_object('sequence', last_sequence, 'reason', 'context_budget') then continue; end if;
    item_keys := array['sequence','sha256','utf8Bytes'];
    if not item ?& item_keys or item - item_keys <> '{}'::jsonb or not internal.is_run_context_digest(item->'sha256')
      or not internal.is_run_context_integer(item->'utf8Bytes', 0, 131072) then return false; end if;
    used_bytes := used_bytes + (item->>'utf8Bytes')::bigint;
  end loop;
  return used_bytes <= (budget->>'maxUtf8Bytes')::bigint and used_bytes <= (budget->>'maxEstimatedTokens')::bigint
    and used_bytes = (budget->>'usedUtf8Bytes')::bigint and used_bytes = (budget->>'estimatedTokens')::bigint;
end;
$$;

create or replace function internal.is_factory_memory_run_context_manifest(payload jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  item jsonb;
  memories jsonb := payload->'memories';
  budget jsonb := payload->'budget';
  memory_ids text[] := '{}';
  revision_ids text[] := '{}';
  base_keys constant text[] := array['memoryId','revisionId','status'];
  uuid_pattern constant text := '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
  memory_bytes integer := 0;
  used_bytes integer;
begin
  if payload->'version' is distinct from '2'::jsonb then
    return internal.is_run_context_manifest(payload);
  end if;
  if octet_length(payload::text) > 131072
    or jsonb_typeof(memories) is distinct from 'array'
    or jsonb_typeof(budget) is distinct from 'object' then return false; end if;
  if jsonb_array_length(memories) > 8
    or not internal.is_run_context_integer(budget->'usedUtf8Bytes', 0, 131072)
    or not internal.is_run_context_integer(budget->'estimatedTokens', 0, 131072)
    or budget->'usedUtf8Bytes' <> budget->'estimatedTokens' then return false; end if;
  used_bytes := (budget->>'usedUtf8Bytes')::integer;

  for item in select value from jsonb_array_elements(memories) loop
    if jsonb_typeof(item) is distinct from 'object' or not item ?& base_keys
      or jsonb_typeof(item->'memoryId') is distinct from 'string'
      or jsonb_typeof(item->'revisionId') is distinct from 'string'
      or item->>'memoryId' !~ uuid_pattern or item->>'revisionId' !~ uuid_pattern
      or item->>'memoryId' = any(memory_ids) or item->>'revisionId' = any(revision_ids)
      then return false; end if;
    memory_ids := array_append(memory_ids, item->>'memoryId');
    revision_ids := array_append(revision_ids, item->>'revisionId');
    if item->'status' = '"selected"'::jsonb then
      if not item ?& array['approvalId','sha256','utf8Bytes']
        or item - (base_keys || array['approvalId','sha256','utf8Bytes']) <> '{}'::jsonb
        or jsonb_typeof(item->'approvalId') is distinct from 'string'
        or item->>'approvalId' !~ uuid_pattern
        or not internal.is_run_context_digest(item->'sha256')
        or not internal.is_run_context_integer(item->'utf8Bytes', 1, 4096)
        then return false; end if;
      memory_bytes := memory_bytes + (item->>'utf8Bytes')::integer;
    elsif item->'status' is distinct from '"excluded"'::jsonb
      or item->'reason' is distinct from '"context_budget"'::jsonb
      or item - (base_keys || array['reason']) <> '{}'::jsonb then return false;
    end if;
  end loop;

  if memory_bytes > used_bytes
    or not internal.is_run_context_integer(budget->'maxUtf8Bytes', used_bytes, 131072)
    or not internal.is_run_context_integer(budget->'maxEstimatedTokens', used_bytes, 131072)
    then return false; end if;
  -- Reuse the established validator for all non-memory fields.
  return internal.is_run_context_manifest(
    payload - 'memories' || jsonb_build_object('version', 1, 'budget',
      budget || jsonb_build_object('usedUtf8Bytes', used_bytes - memory_bytes,
        'estimatedTokens', used_bytes - memory_bytes)));
end;
$$;
