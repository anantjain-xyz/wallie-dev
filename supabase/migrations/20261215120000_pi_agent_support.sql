-- Add the Pi coding agent (`pi`) as a workspace agent provider.
--
-- Pi takes `<provider-id>/<model-id>` model references like OpenCode and uses
-- the same saved per-user keys: the OpenCode Zen key for the reserved
-- `opencode` provider, otherwise the custom key for the model's provider id.
-- Pi runs use personal credentials only; factory secret bindings, benchmarks,
-- and MCP manifests keep their existing provider lists.

alter table public.workspace_agent_config
  drop constraint if exists workspace_agent_config_value_json_known_keys;

alter table public.workspace_agent_config
  add constraint workspace_agent_config_value_json_known_keys check (
    case key
      when 'concurrency_limit' then
        jsonb_typeof(value_json) = 'number'
        and (value_json::text)::numeric = floor((value_json::text)::numeric)
        and (value_json::text)::numeric between 1 and 20
      when 'stall_timeout_ms' then
        jsonb_typeof(value_json) = 'number'
        and (value_json::text)::numeric = floor((value_json::text)::numeric)
        and (value_json::text)::numeric between 30000 and 1800000
      when 'max_retries' then
        jsonb_typeof(value_json) = 'number'
        and (value_json::text)::numeric = floor((value_json::text)::numeric)
        and (value_json::text)::numeric between 0 and 10
      when 'agent_provider' then
        jsonb_typeof(value_json) = 'string'
        and value_json #>> '{}' in ('codex', 'claude-code', 'cursor', 'opencode', 'pi')
      when 'agent_model' then
        jsonb_typeof(value_json) = 'string'
        and length(value_json #>> '{}') between 1 and 100
        and (
          value_json #>> '{}' ~ '^[a-z0-9][a-z0-9._-]{0,98}[a-z0-9](\[1m\])?$|^[a-z0-9]$'
          or value_json #>> '{}' ~ '^[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?/~?[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?(/[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?)*$'
        )
      else true
    end
  );

create or replace function public.check_session_agent_credential(
  p_workspace_id uuid, p_creator_member_id uuid, p_agent_provider text, p_agent_model text
) returns text language sql stable security invoker set search_path = '' as $$
  select coalesce((
    select case p_agent_provider
      when 'codex' then (
        select case
          when credential.access_token_expires_at <= statement_timestamp() then 'expired'
          when credential.credential_type = 'chatgpt_auth_json' and credential.auth_reconnect_required
            then 'reconnect_required'
          else 'ready'
        end
        from public.user_codex_credentials credential
        where credential.user_id = member.user_id
      )
      when 'claude-code' then (
        select 'ready'::text from public.user_claude_code_credentials credential
        where credential.user_id = member.user_id
      )
      when 'cursor' then (
        select case
          when credential.reconnect_required then 'reconnect_required'
          when credential.api_key_expires_at <= statement_timestamp() then 'expired'
          else 'ready'
        end
        from public.user_cursor_credentials credential
        where credential.user_id = member.user_id
      )
      when 'opencode' then (
        select case
          when provider.id = 'opencode' then (
            select 'ready'::text from public.user_opencode_credentials credential
            where credential.user_id = member.user_id
          )
          else (
            select 'ready'::text from public.user_opencode_provider_credentials credential
            where (credential.user_id, credential.provider_id) = (member.user_id, provider.id)
          )
        end
        from internal.open_code_model_provider(p_agent_model) provider(id)
      )
      when 'pi' then (
        select case
          when provider.id = 'opencode' then (
            select 'ready'::text from public.user_opencode_credentials credential
            where credential.user_id = member.user_id
          )
          else (
            select 'ready'::text from public.user_opencode_provider_credentials credential
            where (credential.user_id, credential.provider_id) = (member.user_id, provider.id)
          )
        end
        from internal.open_code_model_provider(p_agent_model) provider(id)
      )
    end
    from public.workspace_members member
    where (member.workspace_id, member.id) = (p_workspace_id, p_creator_member_id)
      and member.kind = 'human' and member.is_active
  ), 'missing')
$$;
revoke all on function public.check_session_agent_credential(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.check_session_agent_credential(uuid, uuid, text, text) to service_role;

create or replace function internal.assert_current_factory_agent_credential(p_user_id uuid, p_agent_provider text, p_agent_model text)
returns void language plpgsql security invoker set search_path = '' as $$
declare credential_available boolean;
begin
  case p_agent_provider
    when 'codex' then
      perform 1 from public.user_codex_credentials c where c.user_id = p_user_id
        and (c.access_token_expires_at is null or c.access_token_expires_at > clock_timestamp())
        and (c.credential_type <> 'chatgpt_auth_json' or not c.auth_reconnect_required)
        for share;
      credential_available := found;
    when 'claude-code' then
      perform 1 from public.user_claude_code_credentials c where c.user_id = p_user_id for share;
      credential_available := found;
    when 'cursor' then
      perform 1 from public.user_cursor_credentials c where c.user_id = p_user_id
        and not c.reconnect_required and c.api_key_expires_at > clock_timestamp() for share;
      credential_available := found;
    when 'opencode', 'pi' then
      if split_part(p_agent_model, '/', 1) = 'opencode' then
        perform 1 from public.user_opencode_credentials c where c.user_id = p_user_id for share;
      else
        perform 1 from public.user_opencode_provider_credentials c where c.user_id = p_user_id
          and c.provider_id = split_part(p_agent_model, '/', 1) for share;
      end if;
      credential_available := found;
    else
      credential_available := false;
  end case;
  if not credential_available then
    raise exception 'A current personal credential is required for this agent.' using errcode = 'PT422';
  end if;
end;
$$;
revoke all on function internal.assert_current_factory_agent_credential(uuid, text, text)
  from public, anon, authenticated, service_role;
