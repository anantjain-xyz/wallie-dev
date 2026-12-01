-- OpenRouter names its moving aliases `~<author>/<model>` (for example
-- `openrouter/~deepseek/deepseek-flash-latest`). The slash-separated OpenCode
-- syntax rejected that marker, so the only spelling that could be saved was one
-- OpenCode cannot resolve. Accept one leading `~` on the model id, mirroring
-- parseOpenCodeModelId in src/lib/agent-config/contracts.ts.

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
        and value_json #>> '{}' in ('codex', 'claude-code', 'cursor', 'opencode')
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

-- Credential readiness and scoped bindings select the provider through this
-- helper; an alias must resolve to the same provider as any other model.
create or replace function internal.open_code_model_provider(p_agent_model text)
returns text language sql immutable strict set search_path = '' as $$
  select case when btrim(p_agent_model) ~ '^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?/~?[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?(?:/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?)*$'
    then split_part(btrim(p_agent_model), '/', 1) end;
$$;

-- OpenCode reports an unknown model only as an opaque server error. The runner
-- now names that cause, and it is the workspace's model setting to correct.
create or replace function internal.terminal_run_failure(p_error text) returns jsonb
language sql immutable set search_path='' as $$
  with classified as (
    select case
      when p_error ilike 'Session%execution budget exhausted%'
        then 'budget'
      when p_error like 'Checkpoint publication %'
        or p_error like 'Checkpoint candidate expired before adoption.%'
        or p_error like 'Source checkpoint could not be recorded.%'
        or p_error like 'Runtime prompt or credential material cannot be included in a code checkpoint.%'
        or p_error like 'Changed Git LFS files require external payload storage%'
        or p_error like 'Changed Git submodules require separate object storage%'
        or p_error like 'Git content filters or normalization attributes cannot be included%'
        then 'publication'
      when p_error ~ '^Stalled: no activity for [0-9]+s'
        or p_error ~ '^Worker attempt exceeded its [0-9]+ms deadline\.'
        or p_error in ('Worker attempt deadline expired before execution.',
          'Worker attempt deadline expired before dispatch.')
        or p_error='Stalled: claimed job has no execution for this attempt'
        then 'timeout'
      when p_error ~* '^(Codex|Claude Code|Cursor|OpenCode) is not connected'
        or p_error like 'Session has no active human owner in this workspace with a %'
        or p_error='Session has no active human owner in this workspace connected to Cursor.'
        or p_error like 'OpenCode provider % is not connected for user %'
        or p_error like 'Codex authentication needs to be reconnected%'
        or p_error like 'Codex ChatGPT authentication %'
        or p_error='The saved ChatGPT Codex sign-in needs to be refreshed. Reconnect Codex in Settings.'
        or p_error='Cursor needs to be reconnected in Settings.'
        or p_error='The Cursor connection expired. Reconnect Cursor in Settings.'
        or p_error ~* '^The saved (Codex|Claude Code|Cursor|OpenCode) credential'
        or p_error ~* '^(Codex|ClaudeCode|Cursor|OpenCode)Runner requires (a Codex credential|an Anthropic API key|a Cursor API key|an OpenCode|an API key for provider)'
        or p_error ~* '^Reconnect (Codex|Claude Code|Cursor|OpenCode)'
        then 'credentials'
      when p_error ~ '^Connect (Vercel|E2B|Daytona) before starting Wallie runs\.'
        or p_error ~ '^The saved (Vercel|E2B|Daytona) connection is invalid\.'
        or p_error ~ '^Run a successful (Vercel|E2B|Daytona) capability check for this repository'
        or p_error ~ '^(Vercel|E2B|Daytona) is disabled in this Wallie deployment\.'
        then 'sandbox_configuration'
      when p_error like 'No GitHub installation%'
        or p_error like 'No repository%'
        or p_error like 'Session has no GitHub repository%'
        then 'repository_configuration'
      when p_error like 'Failed to load workspace agent configuration.%'
        or p_error like 'Unknown agent provider:%'
        or p_error like 'Workspace max_turns must %'
        or p_error like 'Workspace default_model must %'
        or p_error like 'OpenCode does not recognize model %'
        then 'agent_configuration'
      when p_error ~* '^(codex|claude|opencode|cursor) CLI exited with code [0-9]+'
        then 'agent_exit'
      when p_error in ('Agent stopped before completing the task.',
        'Agent ended without a successful completion event.',
        'Claude Code ended without a successful result.')
        or p_error like '% did not produce reviewable output. Wallie only received runner bookkeeping, so no artifact was created.'
        then 'agent_incomplete'
      else 'unknown'
    end as code
  )
  select pg_catalog.jsonb_build_object('version',1,'code',code,'category',
    case when code in ('credentials','sandbox_configuration','repository_configuration','agent_configuration') then 'configuration'
      when code='agent_incomplete' then 'agent_exit' else code end)
  from classified;
$$;
