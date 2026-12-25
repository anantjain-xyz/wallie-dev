-- Which agent provider and model the database lets a foreman profile use, over generated model names.
-- foreman-models-drift.test.ts ties the registry rows read here to the models the worker can run.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- A lowercase slug of 2 to 100 characters that starts and ends with a letter or digit.
create function pg_temp.slug(seed text) returns text language sql immutable as $$
  select substr('g' || translate(repeat(md5(seed), 4), '05', '.-'), 1, 1 + ('x' || substr(md5('size' || seed), 1, 2))::bit(8)::integer % 99) || 'z'
$$;
create temp table candidate(provider text, model text, runnable boolean);
-- Every registered Codex model runs. Any edit of one, and any other name, does not.
insert into candidate
select 'codex', edited.model, edited.exact from internal.factory_workflow_foreman_models listed
cross join lateral (values (listed.model, true), (listed.model || '-next', false), (' ' || listed.model, false),
  (listed.model || ':free', false), (upper(listed.model), false), ('openrouter/openai/' || listed.model, false)) edited(model, exact)
where listed.agent_provider = 'codex';
insert into candidate select 'codex', 'gpt-' || pg_temp.slug('codex' || n), false from generate_series(1, 200) n;
insert into candidate values ('codex', 'gpt-6.2-sol', false), ('codex', 'gpt-5.3-codex', false), ('codex', '', false), ('codex', null, false);
-- An OpenCode model runs when it names exactly one OpenRouter author and one model.
insert into candidate
select 'opencode', shaped.model, shaped.exact
from generate_series(1, 200) n cross join lateral (select pg_temp.slug('author' || n) as author, pg_temp.slug('model' || n) as model) part
cross join lateral (values ('openrouter/' || part.author || '/' || part.model, true), ('openrouter/~' || part.author || '/' || part.model, false),
  ('openrouter/' || part.author || '/' || part.model || ':free', false), ('openrouter/' || part.author || '/x/' || part.model, false),
  ('openrouter/' || part.author, false), (part.author || '/' || part.model, false), (upper('openrouter/' || part.author || '/' || part.model), false),
  (' openrouter/' || part.author || '/' || part.model, false), ('openrouter/' || part.author || '/' || part.model || E'\n', false)) shaped(model, exact);
insert into candidate values ('opencode', '', false), ('opencode', null, false);
-- No other provider runs, whatever the model.
insert into candidate select other.provider, candidate.model, false
from candidate cross join (values ('claude-code'), ('cursor'), ('pi'), (null)) other(provider) where candidate.runnable;

select ok((select count(*) filter (where runnable) > 200 and count(*) filter (where not runnable) > 1000 from candidate),
  'the generated profiles include runnable and refused ones');
-- Fix: daeb4989 (#1266)
select is_empty($$
  select provider, model, runnable from candidate
  where internal.is_factory_workflow_foreman_profile(
    jsonb_build_object('agent', jsonb_build_object('provider', provider, 'model', model))) is distinct from runnable
$$, 'the database accepts a foreman profile only for a registered Codex model or one exact OpenRouter author and model');

select * from finish();
rollback;
