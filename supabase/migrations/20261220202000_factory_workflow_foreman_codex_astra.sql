-- Migration: factory_workflow_foreman_codex_astra
--
-- The recommended Codex model, `gpt-6.3-astra`, could not run the workflow
-- foreman: it was missing from `internal.factory_workflow_foreman_models`, so a
-- Codex profile that follows the recommendation failed publication or returned
-- `profile_unavailable` at ticket issue.
--
-- `foreman-openai.ts` now pins the alias to snapshot `gpt-6.3-astra-2026-12-11`
-- at $8 / $40 per million input / output tokens. List the alias and the
-- snapshot here, mirroring `FOREMAN_MODELS.codex` in
-- `src/lib/factory-workflows/foreman-provider-route.ts`.

set lock_timeout = '5s';

insert into internal.factory_workflow_foreman_models (agent_provider, model) values
  ('codex', 'gpt-6.3-astra'),
  ('codex', 'gpt-6.3-astra-2026-12-11')
on conflict (agent_provider, model) do nothing;
