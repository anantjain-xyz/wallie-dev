# Model catalog

Wallie keeps two kinds of model data: a **reviewed registry** in code and a **live catalog** of OpenRouter models in the database. The registry decides what workspaces run by default. The catalog only helps people pick a model.

## What is pinned

- **Recommendations.** `AGENT_MODEL_RECOMMENDATIONS` (`src/lib/agent-config/model-recommendations.ts`) and the reviewed alternatives in `src/lib/agent-config/model-catalog.ts` stay manual. A workspace with no `agent_model` follows the recommendation, so a bump is a reviewed commit that moves those workspaces and marks their checks stale. Discovery never changes a recommendation, and does not suggest one.
- **Explicit choices.** Choosing a model in a picker, whether curated or discovered, saves an explicit `agent_model`. That workspace then stops following recommendation bumps, as a custom id always has. The pickers say so.
- **Activated revisions.** A factory definition revision freezes its model. Discovery changes what can be picked, never what an activated revision runs.
- **Codex foreman rates.** OpenAI publishes no machine-readable prices, so each Codex foreman model has a pinned snapshot and rate in `foreman-openai.ts` and an exact row in `internal.factory_workflow_foreman_models`. See [Factory workflow foreman](factory-workflow-foreman.md).

## What is live

- **`internal.provider_model_catalog`** caches OpenRouter's public `GET https://openrouter.ai/api/v1/models` (no key). Each row keeps the model id as the OpenCode / Pi agent model string `openrouter/<author>/<model>`, its canonical slug, name, context length, top provider's max completion tokens, prompt / completion / request / reasoning prices, and supported parameters. Ids with `:` variants and moving `~` aliases are skipped. A model a refresh no longer lists is marked `delisted_at` and pruned after 30 days.
- **Refresh.** `refreshProviderModelCatalog` (`src/lib/agent-config/provider-model-catalog-refresh.ts`) runs in the Node worker's reconciliation sweep and in Cloudflare maintenance. `claim_provider_model_catalog_refresh` hands out a 5-minute lease only when the last success is 12 hours old and the last attempt 15 minutes old, so runners never stampede OpenRouter. The response is size-bounded (8 MiB), refuses redirects, and is validated with Zod entry by entry. `refresh_provider_model_catalog` upserts under the lease, and refuses to delist anything when the new list is under half the current one.
- **Access.** The tables have RLS on, no policies, and no grants, not even to `service_role`. Only the two service-role definer functions write them. Signed-in users read display fields through `list_provider_model_catalog()`, a definer function granted to `authenticated` only; the app calls it from `GET /api/model-catalog` with the user's RLS client. The data is public provider metadata, with no workspace column.
- **Bots.** `list_provider_model_catalog()` also returns `tool_calling`: the cached model lists `tools`, `tool_choice` and `max_tokens`, which every bot request requires. A bot's Model setting and the workspace's Bot model setting (Workspace → General) offer only listed models with that mark, and unlike the agent pickers the save is strict: `set_bot_model` and `set_workspace_bot_model` refuse a model the catalog does not list with it. See [Bots → Model](bots.md#model).
- **Pickers.** Onboarding, Settings → Runtime, and the factory definition structured editor show, for OpenCode and Pi, the curated Recommended and Reviewed alternatives first, then a searchable "All OpenRouter models" list with price per million input / output tokens, context length, and a "Foreman-capable" mark. A saved model missing from, or delisted by, the catalog gets a soft warning. Saving still validates syntax only, because the cache can be stale and BYOK ids exist.

## Prices stay correct at spend time

Catalog prices are for display. Agent runs keep metering through their usage paths, and unknown usage stays `unavailable`. The OpenRouter foreman reads live endpoint prices on every attempt and blocks when no endpoint enforces `max_tokens`.

"Foreman-capable" in the pickers means the cached model lists `max_tokens`, has prompt and completion prices, and is not in `internal.factory_workflow_foreman_model_denylist`. It is a hint, not the gate: enrollment accepts any exact, non-denylisted `openrouter/<author>/<model>` model, and the per-attempt live check decides whether a call is made.
