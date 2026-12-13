# Scoped workflow foreman

A route node can pin a foreman profile in `routePolicy.nodes[routeId].foremanProfile`. Wallie runs inference once for that exact occurrence, then uses the graph's typed commands to validate and apply the recorded plan.

## Configuration

- Set `definitionRevisionId` and `definitionDigest` to a previously activated foreman definition in the same factory. Its named route prompt and approved scope must match the route.
- Declare the route's destinations, confidence threshold, and fallback. Configure a bounded `delegationPolicy` with a separate profile for each eligible child target.
- Use a Codex or OpenCode execution profile on a listed foreman model. The foreman calls the profile's own model with its scoped credential binding, and the credential stays out of the model messages.
  - **Codex** binds an OpenAI API key and GPT‑5.4 mini or GPT‑5.5 (or their snapshot ids). Wallie resolves them to fixed snapshots with standard text rates. Other Codex models, including the recommended agent model, cannot run the foreman. [GPT-5.4 mini rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini), [GPT-5.5 rates](https://developers.openai.com/api/docs/models/gpt-5.5)
  - **OpenCode** binds an OpenRouter key (OpenCode provider `openrouter`) and one of the catalog's exact `openrouter/<author>/<model>` models, including the OpenCode recommendation that new workspaces use. Moving `~` aliases and other OpenCode providers cannot run the foreman because they cannot be priced or pinned before the call.
  - The list is `FOREMAN_MODELS` in `src/lib/factory-workflows/foreman-provider-route.ts`, mirrored by `internal.factory_workflow_foreman_models`. The workflow editor offers, enrollment accepts, ticket issue admits, and each transport calls only an exact listed provider and model. Change both lists together in a migration. Removing a model stops every workflow whose activated foreman profile pins it.
- Size inference and child capacity within the shared root budget. Each issue makes one tool-free request whose output is capped against the remaining tokens and dollars.
  - **Codex** counts the exact input with the Responses token-count endpoint, then meters observed tokens at the uncached standard rate for the pinned snapshot. [Responses token counting](https://developers.openai.com/api/docs/guides/token-counting)
  - **OpenRouter** has no token counter, so Wallie bounds input at one token per UTF-8 byte of each message's content, plus 16 tokens of framing per message and a 256-token template allowance, and prices it at the highest prompt and completion price among the model's published endpoints, rounded up to 12 significant digits. The chat completion sets `max_tokens` to the capped output and `max_price` to those prices, requests JSON mode when an endpoint supports it, and routes only to providers that do not collect prompt data. Only endpoints that list `max_tokens` are priced, and `require_parameters` is always set, so OpenRouter cannot route to an endpoint that would drop the output cap. A model with no such endpoint blocks before any paid call. Wallie accepts an answer from the requested model or the canonical slug OpenRouter lists for it, unwraps a single surrounding code fence, and keeps the charge and receipt even when it refuses the answer. OpenRouter's reported charge becomes the measured cost. Without one, the cost stays unavailable and the reserve remains held. Reserve enough tokens for the byte bound: it is roughly four times the real prompt size.

## Commands

| Command      | Required scope                                                                      | Durable result                                                                        |
| ------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `route`      | Current route occurrence and declared destinations                                  | The existing selected, fallback, or clarification decision                            |
| `delegate`   | The preceding recorded route decision and its selected declared child target        | Child session, job, run, and source checkpoint pinned by the normal admission command |
| `read_child` | The preceding route receipt and a child reference offered by this inference attempt | Child phase and exact occurrence identity                                             |

Every plan starts with a route decision. It may also delegate work to the selected destination or inspect one offered child. Fresh commands recheck ownership, lineage, grants, budget, and exact inputs. Foreman runs and command receipts retain the plan, decisions, measured usage, and child provenance. A duplicate request reuses its receipt. Once inference is issued, recovery waits for exact settlement or expiry so it cannot silently issue another provider request.

If settlement is unavailable, Wallie attempts to save measured usage and the original issue's accounting capability in an encrypted private journal. A successful write lets replay settle accounting against that issue. The root budget counts the original reserve for unmeasured tokens or spend, including when both writes fail. After the inference deadline, measured values replace their corresponding reserves as they become available.

The foreman has no checkout or publisher authority. Child jobs use the ordinary pipeline and review path, and the parent source remains bound to human-approved checkpoints.
