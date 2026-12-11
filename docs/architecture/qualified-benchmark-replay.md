# Prepare a qualified benchmark replay image

Live replay uses a project-owned Vercel Sandbox image pinned by its registry digest. The image includes the exact Codex and OpenCode CLIs recorded by the benchmark candidates. The [benchmark suite architecture](benchmark-suites.md) covers captured tasks and the experiment matrix.

## Build and check the image

1. Choose the exact CLI versions from successful capability checks for the factory repository, Vercel connection, and candidate model. Use OpenCode 1, which installs as `opencode-ai`. The candidate checks must report the same versions as the image. [Codex CLI installation](https://github.com/openai/codex#installing-codex-cli) · [OpenCode 1 package source](https://github.com/anomalyco/opencode/blob/v1.2.27/packages/opencode/package.json)
2. Build locally for `linux/amd64`. The [Dockerfile](../../scripts/benchmark-replay.Dockerfile) uses the official Node 22 Debian image with Git, the system CA bundle, and ripgrep for offline source searches. Pass `--build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<digest>` to pin the base across builds. [Vercel Sandbox images](https://vercel.com/docs/sandbox/concepts/images) · [Node Docker image](https://github.com/nodejs/docker-node) · [OpenCode ripgrep resolution](https://github.com/anomalyco/opencode/blob/v1.2.27/packages/opencode/src/file/ripgrep.ts#L122-L138)

   ```bash
   CODEX_VERSION='<exact Codex version, e.g. 0.88.0>'
   OPENCODE_VERSION='<exact OpenCode 1 version, e.g. 1.2.27>'

   docker buildx build --platform linux/amd64 --load \
     --build-arg "CODEX_VERSION=$CODEX_VERSION" \
     --build-arg "OPENCODE_VERSION=$OPENCODE_VERSION" \
     --tag wallie-benchmark-replay:local \
     - < scripts/benchmark-replay.Dockerfile
   ```

3. Run the image with networking disabled. Record the version and SHA-256 for each resolved executable. The worker resolves the same entrypoint with `readlink -f`, hashes it, and runs that exact path. Hash the npm launcher when it is the resolved entrypoint. The registry digest pins the launcher and its packaged dependencies together.

   ```bash
   CLI_PROOF='
     test -w /vercel/sandbox
     cd /tmp
     node --version
     git --version
     rg --version
     for cli in codex opencode; do
       executable=$(readlink -f "$(command -v "$cli")")
       printf "%s\n" "$executable"
       sha256sum "$executable"
       "$executable" --version
     done
   '
   docker run --rm --platform linux/amd64 --network none wallie-benchmark-replay:local sh -ec "$CLI_PROOF"
   ```

## Publish and pin the image

Use the Vercel project configured in the workspace's Vercel Sandbox connection. Sign in to the Vercel CLI as an operator with registry write access. Use a unique tag for each build.

```bash
vercel link
vercel vcr login docker
IMAGE_TAG='<unique build tag>'
REGISTRY_REPOSITORY='vcr.vercel.com/<team-slug>/<project-name>/wallie-benchmark-replay'
docker tag wallie-benchmark-replay:local "$REGISTRY_REPOSITORY:$IMAGE_TAG"
docker push "$REGISTRY_REPOSITORY:$IMAGE_TAG"
docker pull --platform linux/amd64 "$REGISTRY_REPOSITORY:$IMAGE_TAG"
vercel vcr tag inspect wallie-benchmark-replay "$IMAGE_TAG"
```

Compare the push and pull digests. In Vercel, wait for the uploaded image to show **Ready**. Record the registry manifest digest as `vcr.vercel.com/<team-slug>/<project-name>/wallie-benchmark-replay@sha256:<digest>`. The local Docker image ID identifies a different object. [Vercel Container Registry](https://vercel.com/docs/container-registry#verify-an-image-before-you-use-it)

Run the same proof in a fresh Vercel sandbox after the image is ready. Compare the versions and digests against the local results. [Vercel Sandbox CLI](https://vercel.com/docs/sandbox/sdk/cli#sandbox-run)

```bash
PINNED_IMAGE="$REGISTRY_REPOSITORY@sha256:<registry manifest digest>"
sandbox run --scope '<team-slug>' --project '<project-name>' --image "$PINNED_IMAGE" \
  --network-policy deny-all --timeout 1m --rm -- sh -ec "$CLI_PROOF"
```

## Configure the live connection

| Setting                                | Where to set it                                                                                                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WALLIE_BENCHMARK_LIVE_IMAGE_PROFILE`  | Vercel web deployment, as one JSON object with the registry reference and CLI proofs below.                                                                                      |
| `NEXT_PUBLIC_APP_URL`                  | Private Cloudflare Workerd deployment. Use the HTTPS origin of the Vercel web deployment that serves the relay.                                                                  |
| `WALLIE_WORKER_DISPATCH_ENABLED=true`  | Workerd deployment authorized to claim live benchmark jobs.                                                                                                                      |
| `WALLIE_ENCRYPTION_KEY`                | Existing workspace secret encryption setting. Use the deployment's current key on the web and worker runtimes.                                                                   |
| Vercel Sandbox connection              | Workspace settings. Use the project that can pull the private VCR image and whose signed sandbox identity is accepted by the relay.                                              |
| Dedicated OpenAI or OpenRouter API key | Factory inference connection, one per provider. Provision the key through the authenticated factory endpoint. Keep it out of the image, image profile, and deployment variables. |

Deployment protection must allow the sandbox proxy to reach `/api/internal/benchmark-openai` and `/api/internal/benchmark-openrouter` at the configured HTTPS origin. Each route verifies the signed Vercel identity on each proxied request and relays only its own provider's URLs.

```json
{
  "image": "vcr.vercel.com/<team-slug>/<project-name>/wallie-benchmark-replay@sha256:<digest>",
  "codex": { "cliVersion": "<version>", "cliDigest": "<64 lowercase hex characters>" },
  "opencode": { "cliVersion": "<version>", "cliDigest": "<64 lowercase hex characters>" }
}
```

A factory manager provisions the connection with `POST /api/workspaces/{workspaceId}/factories/{factoryId}/benchmarks/inference-connection` and `{"action":"connect","apiKey":"<dedicated OpenAI project key>"}`. The request may name the provider with `"provider":"openai"` or `"provider":"openrouter"` (with an OpenRouter key, `sk-or-v1-...`); without it the route connects the provider of the qualified live runner. The route checks the key against that provider's key pattern in the registry and refuses a provider the registry does not hold. The response includes the connection revision, Vercel connection revision, and image profile. Create a new connection revision and freeze a new matrix after deploying a new image profile.

Connections are per provider. Each factory has at most one current connection for each provider; connecting a provider again revokes only that provider's previous revision, and revisions never change. `GET` on the same endpoint returns the current connection of the provider named by `?provider=`, or of the qualified runner's provider when the query names none; an unregistered provider returns HTTP 400. Wallie has no Settings form for these connections yet; use the endpoint.

Every pin belongs to the provider of its candidate. A candidate's provider is the prefix of its canonical model key (`<provider>/<model>`), and its runner is that provider's registry runner revision. A frozen Workerd candidate pins the current connection of its own provider; a candidate whose provider has no current connection has no Workerd profile and cannot freeze. A live schedule pins the runner and connection of its candidates' provider, so one schedule runs candidates of one provider; the schedule request's `runnerRevision` must name that runner. An admitted live trial pins its candidate's runner. Any revision of another provider is refused as unavailable, like a revoked one; nothing falls back to another provider's key. Starting a trial and the relay's permit check the pinned revision's provider against the trial's runner and the candidate's model key again, and the relay also refuses a permit whose provider is not the provider of the relay target. The relay sends the key in the provider's registry auth header.

Rollout of per-candidate provider pins: apply the database migration first, then deploy the app. The live schedule RPC takes a trailing `p_runner_revision` that defaults to null; an older app that omits it gets the runner of its candidates' provider, which is the OpenAI runner for every existing comparison.

Use the same dated OpenAI snapshot in both candidates. Codex uses its bare model ID. OpenCode registers `openai/<model-id>` as both its main and small model. Select Workerd for both candidates, an eligible captured task, and a `blocked` replay policy. Configure the schedule with `runnerRevision: "openai-responses-v1"`, the exact `inferenceConnectionRevision`, and a positive execution reserve.

### OpenRouter candidates

Models from vendors without their own registry provider, such as Google Gemini or DeepSeek, run through OpenRouter. Wallie registers no direct Google or DeepSeek provider. OpenRouter candidates run only with OpenCode; the Codex runner refuses them with "OpenRouter benchmark replay runs only with OpenCode.", and the database gives a Codex candidate no OpenRouter model key.

- Set the factory definition's OpenCode agent model to `openrouter/<vendor>/<model>`, for example `openrouter/deepseek/deepseek-chat-v3.1`, and save an OpenCode provider credential for `openrouter` so the capability check can run. The canonical model key is the same string; the upstream model ID is everything after the first slash (`<vendor>/<model>`). The registry accepts lowercase vendor and model segments only, so OpenRouter variants such as `:free` and aliases such as `~vendor/...` are refused.
- Connect OpenRouter benchmark inference with a dedicated OpenRouter key, as above. Configure the schedule with `runnerRevision: "openrouter-chat-v1"` and that connection's revision. One schedule runs candidates of one provider, so an OpenRouter candidate cannot share a live schedule with a direct OpenAI candidate; compare OpenAI models through OpenRouter instead when a single schedule must hold both.
- In the sandbox, OpenCode uses its bundled `@ai-sdk/openai-compatible` package with base URL `https://openrouter.ai/api/v1`, and only the `openrouter.ai` proxy rule is open. The relay forwards `POST https://openrouter.ai/api/v1/chat/completions`. It refuses fields that change OpenRouter routing or reach other systems (`models`, `provider`, `route`, `plugins`, `transforms`, web search) before anything is reserved or sent. It forwards each streamed `data:` payload as received, unknown fields such as `reasoning_details` included, but not byte for byte: it rewrites each frame as `data: <payload>`, drops SSE comment lines such as OpenRouter's keep-alive comments, and settles before forwarding `data: [DONE]`.
- OpenRouter is `provider-unpinned` with the `response.model` identity source: each request records the `model` the response reports, with no fingerprint. Every streamed chunk must report the same `model`, or the request fails. The output of the first model has by then reached the CLI, so the failed request keeps the first model as its observed model and records the other as its conflicting model. It counts as two identities: the trial receipt is `mixed` and the candidate is excluded, whatever later requests report. A reported model other than the requested ID is accepted and recorded; if the reported model changes between requests of a candidate, the candidate is excluded from the frontier with `model_identity_changed`, as for any provider-unpinned model.
- OpenRouter may serve one model ID from several upstream hosts, and its responses name the host in `provider`. Wallie neither pins nor records the host. Benchmark results therefore measure the model under the routing OpenRouter applies to the benchmark key. The relay refuses routing fields in a request, but provider preferences saved on the OpenRouter account or key still apply, and they can differ from those of the key production sessions use. Give both keys the same OpenRouter routing settings before reading a benchmark result as a prediction for production.
- Usage comes from the final stream chunk: `prompt_tokens` (which includes `prompt_tokens_details.cached_tokens`) and `completion_tokens` (which includes `completion_tokens_details.reasoning_tokens`). OpenRouter's reported `cost` is not recorded; cost comes from a workspace model price, as for OpenAI.

## Provider facts

Each side keeps upstream provider facts in one registry. TypeScript reads them from [`inference-providers.ts`](../../src/lib/factory-benchmarks/inference-providers.ts). The database reads the runner revision, dated model ID pattern, canonical model key prefix, observed model source, and model pinning from `internal.benchmark_inference_providers`, which only migrations write. The registry also lists the harnesses each provider supports. Parity tests in Vitest and pgTAP keep the two registries equal. `openai` (Responses, Codex and OpenCode) and `openrouter` (chat completions, OpenCode only) exist. Each inference connection references its registry row.

A provider's identity policy, its `model_pinning` and `observed_model_source`, never changes once the provider is registered. Requests and receipts snapshot the pinning and were recorded through the source, so a change would alter the meaning of evidence already stored. A trigger refuses any `UPDATE` that changes either column, with SQLSTATE `PT409`; other columns change as before. A provider that needs another policy is a new registry row with its own runner revision.

Rollout of provider-scoped connections: apply the database migration first, then deploy the app. Existing connections become `openai` connections. The configure and read RPCs take an optional provider that defaults to the qualified runner's provider, so an older app keeps working, and the relay permit adds the provider without changing its other fields. The migration must come first: the new app passes the provider to the configure and read RPCs, and a database without the migration rejects that argument, so connection reads and writes fail until it is applied. Only the relay tolerates the other order. It treats a permit that names no provider as an `openai` permit, because every connection stored before this change belongs to `openai`; a relay for any other provider refuses such a permit.

## Verify what a trial records

- Workerd restores the exact source in a disposable sandbox. It removes Git credentials, verifies deny-all egress, then allows only the proxy rule for the provider's host (`api.openai.com` or `openrouter.ai`). A one-use canary binds the signed sandbox ID. Workerd verifies denied egress before the relay can authorize inference or the CLI receives the task prompt.
- The relay forwards authorized requests to the provider's inference URL (`POST https://api.openai.com/v1/responses` or `POST https://openrouter.ai/api/v1/chat/completions`). It checks the requested model against the frozen snapshot and reads the observed model through the provider's registry `observedModelSource`. For a `pinned` provider such as OpenAI the observed model must equal the snapshot. For a `provider-unpinned` provider any observed model is accepted and recorded, with its fingerprint when the source reports one, and the trial receipt records a `single` or `mixed` identity; see [model identity](./benchmark-suites.md#model-identity). The relay retains provider usage. A successful canary consumes no provider request.
- When a provider-unpinned request is cancelled or cut off after the relay accepted an identity from the response, it settles as unavailable with that model, and its fingerprint when the source reports one. A pinned request settles as unavailable without one, as before.
- A provider-unpinned request that closed as unavailable before its response arrived can still record the model and fingerprint the provider reported, with or without usage. It fills a missing identity once and never replaces a recorded one; another identity is refused. The trial receipt's identity, and so the frontier's identity count, include it. The request's status, finish time and usage are unchanged, so late usage can still settle once. Pinned requests do not take this path.
- A response that reports a second model is recorded through `record_factory_benchmark_inference_model_conflict` after the request settles. It records one conflicting model for a settled provider-unpinned request that has an observed model, accepts the same call again, refuses a different second model, and refreshes the trial receipt's identity when the trial already closed. Rollout: apply the migration before deploying the app; an older app never calls the function.
- Rollout of the model identity policy: apply the database migration first, then deploy the app. Existing providers, requests, and receipts become `pinned`, with no fingerprint and a `single` identity, so every existing row keeps its meaning. The settlement RPC adds a trailing fingerprint argument that defaults to null, so an older app keeps working.
- The result retains prompt and source digests, the artifact, the private checkpoint, and the inference receipt. When the provider reports complete usage Wallie records measured token counts. Each request also keeps the cached-input and reasoning token counts the provider reported, read through the provider's usage fields in the registry; a missing or inconsistent detail is unknown and never fails the request. The receipt sums a detail only when every request in the trial reported it. Partial counts remain in the inference receipt, and the run's aggregate token usage is unavailable. Dollar cost is unavailable, so the scheduler retains the execution reserve. When the comparison pinned a workspace model price at freeze time, the frontier prices the measured tokens instead, billing reasoning tokens once as output. It bills the cached share at the cached-input price only when the trial's inference receipt is complete (no request has unavailable usage) and its input and output totals equal the run's token counts being priced; otherwise, including when the cached count is unknown, every input token is billed at the full input price. See [model prices](./benchmark-suites.md#model-prices). The scheduler still treats the spend as unavailable.
- Rollout of cached and reasoning usage: apply the database migration first, then deploy the app. The settlement RPC keeps its earlier arguments and defaults the new ones, so an older app keeps working and records unknown details.
