-- Two corrections to priced benchmark cost.
--
-- 1. Numeric division chooses its result scale from significant digits, so a
--    trial cost of 10,000 USD or more could lose the last of its twelve decimal
--    places. Multiplying by an exact 0.000001 keeps scale twelve for every
--    input, so priced cost is exact as documented.
create or replace function internal.benchmark_model_priced_cost_usd(
  p_price public.benchmark_model_price_revisions, p_input_tokens bigint, p_cached_input_tokens bigint,
  p_output_tokens bigint
) returns numeric language sql immutable set search_path = '' as $$
  select case
    when p_price.id is null or p_input_tokens is null or p_output_tokens is null
      or p_input_tokens < 0 or p_output_tokens < 0 or p_cached_input_tokens < 0
      or p_cached_input_tokens > p_input_tokens then null
    else ((p_input_tokens - coalesce(p_cached_input_tokens, 0)) * p_price.input_usd_per_million
      + coalesce(p_cached_input_tokens, 0) * coalesce(p_price.cached_input_usd_per_million, p_price.input_usd_per_million)
      + p_output_tokens * p_price.output_usd_per_million) * 0.000001::numeric
  end;
$$;

-- 2. Each candidate row pins its price with its own query, and every query in
--    a trigger sees a fresh snapshot. A price save that committed between two
--    candidate inserts of one freeze could pin two revisions for one model
--    key. The pin now holds the save's advisory lock key in shared mode until
--    the freeze commits: a save for that model waits, every candidate of the
--    model pins the same revision, and concurrent freezes never block or
--    deadlock one another.
create or replace function internal.pin_factory_benchmark_candidate_price()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.price_revision_id := null;
  if new.canonical_model_key is not null then
    perform pg_advisory_xact_lock_shared(
      hashtextextended('benchmark-model-price:' || new.workspace_id::text || ':' || new.canonical_model_key, 0));
    select price.current_revision_id into new.price_revision_id from public.benchmark_model_prices price
      where (price.workspace_id, price.model_key) = (new.workspace_id, new.canonical_model_key);
  end if;
  return new;
end;
$$;
