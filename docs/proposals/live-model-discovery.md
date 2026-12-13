# Proposal: live model discovery

Status: **decided: Option B** (2026-12-13). The open questions were settled with these defaults:

- The OpenRouter foreman gate becomes the `openrouter/<author>/<model>` pattern plus a reviewed denylist. Each attempt is still capped by live prices and by the per-attempt and per-session budgets. There is no separate per-model price ceiling.
- `gpt-6.3-astra` is pinned to snapshot `gpt-6.3-astra-2026-12-11` at $8 / $40 per million input / output tokens. These are the list prices OpenRouter passes through, and they match the already-pinned GPT-5.5 and GPT-5.4 mini rates. Only astra is added to the Codex foreman.
- Discovery uses OpenRouter only and refreshes every 12 hours. A model that drops out of the list shows a warning in pickers but doesn't block runs.
- Recommendations stay manual.
- Choosing a discovered model saves an explicit `agent_model`, and the picker says that this stops the workspace following recommendation bumps.

## Current state

### Agent model registry (code-defined)

- `src/lib/agent-config/model-recommendations.ts` is the single source of truth for each provider's recommended model.
  - `AGENT_MODEL_RECOMMENDATIONS` (lines 49–59):
    - codex: `gpt-6.3-astra`
    - claude-code: `claude-opus-5-5`
    - cursor: `auto`
    - opencode and pi: `openrouter/anthropic/claude-opus-5.5`
  - Each entry is only `{ id, label, reviewedOn }`. The registry holds no pricing, context window, `max_tokens` or capability data.
- `src/lib/agent-config/model-catalog.ts` holds `AGENT_MODEL_ALTERNATIVES`, the other models users can pick. OpenCode and Pi share three OpenRouter alternatives.
  - `pnpm check:model-catalog` (`scripts/check-model-catalog-review.ts`) runs weekly in `.github/workflows/model-catalog-review.yml`. It fails when an entry's `reviewedOn` is more than 90 days old.
- Validation checks syntax only, never the catalog or the provider:
  - `agentModelSchema` and `modelMatchesProvider` in `src/lib/agent-config/contracts.ts`.
  - The DB check constraint `workspace_agent_config_value_json_known_keys`.
  - The definition compiler, `src/lib/factory-definitions/compiler.ts:457`.
  - Users can already type any custom id: see `src/features/onboarding/steps/runtime-step.tsx` (the "Custom model" option) and `src/features/settings/agent-config-section.tsx` (free text).
- **How a registry bump reaches workspaces with no model set (an earlier founder decision):**
  - `src/lib/agent-runner/workspace-config.ts:55-67` and `src/lib/factory-definitions/settings-baseline.ts:143-147` resolve `agent_model ?? getRecommendedAgentModel(provider)` when the model is read. New workspaces are seeded with no `agent_model` (`supabase/migrations/20261220201300_seed_workspace_agent_config.sql`).
  - `src/lib/sandbox-capabilities/readiness.ts:80-91` returns `"stale"` when the last check's `agent_model` differs from the resolved model. So a bump makes those workspaces' checks stale.
  - Pinned sessions keep the model frozen in `factory_definition_revisions.definition_json`. Legacy and provenance-only sessions re-read the workspace config on every run (`src/lib/pipeline/processor.ts:468`).

### Foreman models (allowlisted twice)

- **The DB allowlist:** `internal.factory_workflow_foreman_models (agent_provider, model)`, created in `supabase/migrations/20261220201600_factory_workflow_foreman_models.sql`.
  - Only migrations write it. RLS is on with no policies, and all roles are revoked.
  - `internal.is_factory_workflow_foreman_profile` gates two steps against it: enrollment, and ticket issue (`begin_factory_workflow_foreman_inference_before_triage`).
- **The TypeScript mirror:** `FOREMAN_MODELS` in `src/lib/factory-workflows/foreman-provider-route.ts:30-38`.
  - The TS list and the DB rows are each compared with a hand-written list: `foreman-provider-route.test.ts` and `supabase/tests/factory_workflow_foreman.sql:807-830`. Nothing compares them with each other.
- **Two transports with different pricing models:**
  - **OpenAI (codex):** `src/lib/factory-workflows/foreman-openai.ts:34-41`.
    - Pinned snapshot plus rates: `gpt-5.4-mini-2026-03-17` and `gpt-5.5-2026-04-23`, in nano-USD per token.
    - Exact input counting through `/v1/responses/input_tokens`. Output is capped by the remaining tokens and the remaining spend at the pinned rate.
    - `createOpenAiForemanProvider` blocks any model that has no `modelRates` entry.
  - **OpenRouter (opencode):** `src/lib/factory-workflows/foreman-openrouter.ts`. This path is already live-priced.
    - Each attempt fetches `GET /api/v1/models/{author}/{model}/endpoints` with `no-store`.
    - `readPricing` (lines 128–158) keeps only endpoints that support `max_tokens`, prefers those with `response_format`, and takes the highest price of each kind.
    - The request sends `provider: { require_parameters: true, data_collection: "deny", max_price }` and meters `usage.cost`.
- **Why `gpt-6.3-astra` cannot run the foreman under Codex:**
  - It is missing from `FOREMAN_MODELS.codex` and from the DB table.
  - It has no pinned snapshot or rate in `foreman-openai.ts`.
  - `foreman-provider-route.test.ts:25-26` asserts this.
  - The same model through OpenCode (`openrouter/openai/gpt-6.3-astra`) is allowed.
- **Foreman UI:** `src/features/factory-workflows/editor-fields.tsx:680-687` (`ProfilePicker`) lists every profile.
  - Profile labels (`src/lib/factory-workflows/reference-catalog.ts:150-195`) show no model id.
  - Only template setup filters on `canRunForeman` (`template-setup.tsx:58-61`).
  - Supported models are named only in `docs/architecture/factory-workflow-foreman.md`.
- **Fetching and caching:**
  - Nothing fetches or stores a provider's model list.
  - `provider-key-check.ts` calls `/v1/models` only to validate keys.
  - There is no cache layer: no `unstable_cache`, KV or cache tables.

## The problem

1. **New models are invisible.** A model OpenRouter launches today needs a code edit, a `reviewedOn` date and a deploy before it appears in pickers. A foreman-eligible model also needs a migration. Users can type a custom id, but they get no list, no prices and no warning when the id is wrong.
2. **The recommended Codex model can't run the foreman.** A workspace that follows Wallie's own recommendation sees its Foreman profile block with `profile_unavailable`, and the UI gives no reason.
3. **The UI doesn't say which models work.** Users find out at publication or at ticket issue, not when they pick a profile.
4. **Drift risk.** The TS list and DB allowlist are kept in step by hand. The OpenCode recommendation must also appear in both lists, and that is enforced only by a test.

## What must stay pinned, whichever option you choose

- **Recommendations:** the model that unset workspaces follow stays a reviewed code constant. Live discovery must never move workspaces on its own. If OpenRouter listed a new "default", that would change prompts, cost and behaviour for every unset workspace and mark their checks stale with no human decision. A bump stays a deliberate, reviewed commit, as decided earlier.
- **OpenAI foreman rates:** OpenAI has no machine-readable price API. Its `/v1/models` returns ids only. The Codex foreman therefore keeps a pinned snapshot and rate per model: someone must type the rate in. A snapshot also stops an alias like `gpt-6.3-astra` from silently moving to a new snapshot with different pricing.
- **Foreman safety invariants:**
  - The foreman runs with budget reservations, and every attempt must be capped by price.
  - On OpenRouter: an endpoint must support `max_tokens`, `require_parameters: true` must be sent, and `max_price` must be the ceiling.
  - On OpenAI: rates must be known before the reservation.
  - Discovered metadata may not loosen any of these.
- **Pinned executions:** a definition revision freezes its model. Discovery changes what can be picked, never what an activated revision runs.

## Options

### Option A: keep it static, but make updates cheap and visible

Keep the code registry and the DB allowlist, and reduce the friction:

- A single source for foreman models. Generate the migration rows from `FOREMAN_MODELS` with a script, or have a test that compares the TS constant with the pgTAP expectation.
- Add the `gpt-6.3-astra` snapshot and rates to `foreman-openai.ts`, plus an allowlist migration.
- Show the supported models in the Foreman profile picker, and mark which profiles can't run the foreman and why.
- A weekly CI job diffs OpenRouter's `/api/v1/models` against the catalog and opens an issue listing new models.

|                     |                                                    |
| ------------------- | -------------------------------------------------- |
| Security / cost     | No change; everything stays reviewed.              |
| Multi-tenancy / RLS | None.                                              |
| Migrations          | One for astra, and one per later foreman model.    |
| UX                  | Better labels. New models still wait for a deploy. |

### Option B: live catalog for pickers, pinned foreman allowlist (recommended)

1. **A global discovered-models cache.** Add a new table `internal.provider_model_catalog`:
   - Columns: `provider`, `model_id`, `canonical_slug`, `context_length`, `pricing jsonb`, `supported_parameters text[]`, `fetched_at`, `source_etag`.
   - It is filled by a maintenance job (the worker plus Cloudflare maintenance, like `drainSessionPrMerges`) every 6–24 hours from OpenRouter's public `GET /api/v1/models`, which needs no key and lists prices and `supported_parameters`.
   - Provider data is global, so there is no `workspace_id`. Only service_role may write it.
   - Users read it through a `security definer` RPC or a read-only view granted to `authenticated`. No workspace data passes through it.
   - pgTAP tests cover grants, write denial for `authenticated` and `anon`, and the RPC's output shape.
2. **Pickers** (onboarding, settings, structured editor):
   - The curated, reviewed entries stay first, as "Recommended" and "Reviewed alternatives".
   - Below them, a searchable "All OpenRouter models" list from the cache, showing prices, context window and "foreman-capable".
   - Picking a discovered model writes an explicit `agent_model`, so that workspace no longer follows bumps, as with custom ids today.
   - Saving still validates syntax only. A model missing from the cache gives a soft warning, not an error, because the cache can be stale and BYOK ids exist.
3. **Foreman:**
   - Keep a reviewed allowlist, but loosen it for OpenRouter and add the Codex models.
   - **OpenRouter:** a model counts as foreman-capable when the cached `supported_parameters` include `max_tokens` (and ideally `response_format`) and the pricing is complete and finite.
     - Enrollment is still decided in SQL. Replace the exact-row match with a pattern rule (`openrouter/<a>/<b>`) plus a denylist table, and check capability live at inference time. That check already exists: `readPricing` returns null and blocks when no endpoint supports `max_tokens`.
     - Optionally keep a per-model price ceiling (for example $X per million output tokens) so that a very expensive model can't be enrolled without review.
   - **Codex:** stays exact-allowlisted with pinned snapshot and rates. Add `gpt-6.3-astra` now. A model reaches the Codex foreman only through a reviewed PR.
   - **One source of truth:** add `foreman_route` and `rate` columns to `internal.factory_workflow_foreman_models` for Codex and read them from the DB, so `FOREMAN_MODELS` and `modelRates` stop mirroring the table. Alternatively, keep the TS constant and add a check that compares the two.
4. **Pricing stays correct at spend time, not at display time.**
   - Cached prices are for display only.
   - The OpenRouter foreman keeps fetching live endpoint pricing per attempt, with `max_price`, `require_parameters: true` and the `max_tokens` cap.
   - Agent-CLI runs keep metering through the existing usage paths. Unknown usage stays `unavailable`.
5. **The UI names the supported models.**
   - The Foreman profile picker shows each profile's model with a "can run foreman / can't: reason" badge.
   - It disables profiles that can't run the foreman, both in the editor and in template setup.

|                     |                                                                                                                                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security / cost     | Spending stays guarded by the per-attempt live price and the caps. Discovery adds a public, unauthenticated fetch with no secrets. Response size and schema need bounds, as `readPricing` already has.     |
| Multi-tenancy / RLS | The global table holds no tenant data. Grants need pgTAP tests.                                                                                                                                            |
| Migrations          | One table, plus a foreman-rule change: a denylist instead of an exact allowlist for OpenRouter, and rate columns for Codex. The Codex astra row needs a migration once. Later OpenRouter models need none. |
| UX                  | New OpenRouter models appear within hours. Users see foreman eligibility when they pick.                                                                                                                   |

### Option C: fully live, including per-workspace discovery

Do Option B, and also discover models per workspace using that workspace's own keys:

- OpenAI `/v1/models`, Anthropic `/v1/models`, and OpenRouter's per-key filtered list.
- The list then shows only models the workspace can actually reach.
- Recommendations could follow the "newest model in family X".

|                     |                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security / cost     | Decrypts workspace secrets in a background job, so the key's blast radius widens. Auto-following a "newest" model breaks the reviewed-bump decision and makes checks go stale without warning. |
| Multi-tenancy / RLS | A per-workspace cache table with workspace RLS.                                                                                                                                                |
| Migrations          | More of them.                                                                                                                                                                                  |
| UX                  | Most accurate list. Least predictable behaviour.                                                                                                                                               |

## Recommendation

**Option B.** Ship it as two small PRs, and include the useful parts of Option A:

1. **PR 1, foreman correctness (unblocks astra now):**
   - Add the `gpt-6.3-astra` snapshot and rates to `foreman-openai.ts`, with an allowlist migration.
   - Add a check that `FOREMAN_MODELS` and the DB rows agree.
   - Show the supported models and the can/can't-run badge in the Foreman profile picker, with ui-proof.
2. **PR 2, discovery:**
   - The `internal.provider_model_catalog` table with pgTAP grant tests, the maintenance refresher, and the picker integration.
   - Relax the OpenRouter foreman gate from an exact allowlist to a pattern plus a denylist, optionally with a price ceiling.

Recommendations and their `reviewedOn` stay manual, so a bump stays a deliberate commit that moves unset workspaces and marks their checks stale, as the founder decided. The weekly review job can include a "new models since last review" diff from the cache.

## Open questions for the founder

1. **OpenRouter foreman gate:** may any OpenRouter model whose endpoints support `max_tokens` with known prices enroll as a foreman, or do you want to keep a reviewed allowlist? If you open it up, do you want a per-model price ceiling, and at what level?
2. **The `gpt-6.3-astra` snapshot and rates:** what is the dated snapshot id, and what are the input and output prices you want pinned? Should Codex foreman eligibility also include `gpt-6.2-sol` and `gpt-5.3-codex`?
3. **Which discovery sources should ship first?** OpenRouter only, because it is public with no key and has prices and parameters? Or should pickers also list Anthropic and OpenAI ids, which come without prices?
4. **Refresh cadence and staleness:** is a 6–24 hour refresh acceptable? Should a model that disappears from OpenRouter warn the workspaces that use it (for example on the readiness page), or stay silent until a run fails?
5. **Recommendations stay manual:** please confirm that discovery must never change `AGENT_MODEL_RECOMMENDATIONS` on its own, even as a suggestion PR.
6. **Choosing a discovered model:** is it acceptable that this saves an explicit `agent_model`, so the workspace stops following registry bumps, as a custom id does today? Or should the UI warn about this?
