-- Migration: factory_workflow_foreman_models
--
-- `internal.is_factory_workflow_foreman_profile` accepted any Codex model and
-- any well-formed `openrouter/<author>/<model>` OpenCode model. The worker can
-- only run the foreman for models it can price and pin: the OpenAI transport
-- refuses every Codex model without a pinned snapshot and rates, so a profile
-- on, say, the recommended Codex model enrolled, reserved a foreman attempt,
-- and then always blocked.
--
-- 1. `internal.factory_workflow_foreman_models` lists the exact profile models
--    that can run the foreman, by agent provider. It mirrors `FOREMAN_MODELS`
--    in `src/lib/factory-workflows/foreman-provider-route.ts` and, like
--    `internal.benchmark_inference_providers`, is written only by migrations.
--    Model ids live in table rows, never in function bodies (see
--    `supabase/tests/benchmark_inference_provider_registry.sql`).
-- 2. `internal.is_factory_workflow_foreman_profile` requires the profile's
--    exact provider and model to be listed. Enrollment
--    (`is_enrollable_factory_workflow_foreman`) and ticket issue
--    (`begin_factory_workflow_foreman_inference_before_triage`) already call it,
--    so an unlisted profile now fails publication and returns
--    `profile_unavailable` before any budget is reserved. Profiles on a listed
--    model (GPT-5.5, GPT-5.4 mini and their snapshots on Codex; the catalog's
--    OpenRouter models on OpenCode) are unchanged.

set lock_timeout = '5s';

create table internal.factory_workflow_foreman_models (
  agent_provider text not null check (agent_provider in ('codex', 'opencode')),
  model text not null check (model = btrim(model) and length(model) between 1 and 200),
  primary key (agent_provider, model)
);

comment on table internal.factory_workflow_foreman_models is
  'Exact agent models a workflow foreman profile may use. Written only by migrations; mirrors FOREMAN_MODELS in TypeScript.';

alter table internal.factory_workflow_foreman_models enable row level security;
revoke all on table internal.factory_workflow_foreman_models from public, anon, authenticated, service_role;

insert into internal.factory_workflow_foreman_models (agent_provider, model) values
  ('codex', 'gpt-5.4-mini'),
  ('codex', 'gpt-5.4-mini-2026-03-17'),
  ('codex', 'gpt-5.5'),
  ('codex', 'gpt-5.5-2026-04-23'),
  ('opencode', 'openrouter/anthropic/claude-opus-5.5'),
  ('opencode', 'openrouter/anthropic/claude-sonnet-5.5'),
  ('opencode', 'openrouter/openai/gpt-6.3-astra'),
  ('opencode', 'openrouter/openai/gpt-6.2-sol');

-- Reads the registry, so it is now stable rather than immutable.
create or replace function internal.is_factory_workflow_foreman_profile(p_definition jsonb) returns boolean
    language sql stable
    set search_path to ''
    as $$
  select exists (
    select 1 from internal.factory_workflow_foreman_models listed
    where (listed.agent_provider, listed.model) =
      (p_definition#>>'{agent,provider}', p_definition#>>'{agent,model}')
  );
$$;

revoke all on function internal.is_factory_workflow_foreman_profile(jsonb) from public, anon, authenticated;
