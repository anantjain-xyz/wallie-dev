# Factory API

The versioned API accepts Wallie machine tokens and OAuth access tokens with
the requested scope in the selected factory. Wallie resolves the principal
and exact grant, applies durable quotas, and rechecks the credential in the
database transaction that handles the command.

Get the OpenAPI document from `/api/v1/openapi.json` on your Wallie deployment
for request parameters, response fields, and error codes. Each protected
response is private and non-cacheable.

## Read endpoints

Paths below start with `/api/v1/workspaces/{workspaceId}/factories/{factoryId}`.
Reads require `sessions:read` and cover sessions whose approved writable
repository is bound by an immutable definition or Git root.

| Endpoint                                           | Result                                                   |
| -------------------------------------------------- | -------------------------------------------------------- |
| `GET /sessions`                                    | Sessions and their current review references.            |
| `GET /sessions/{sessionId}`                        | One session with its browser URL and exact review state. |
| `GET /sessions/{sessionId}/conversation`           | Messages and their sanitized source associations.        |
| `GET /runs`                                        | Runs, optionally filtered by `sessionId`.                |
| `GET /runs/{runId}`                                | One run with its artifact identity and coverage.         |
| `GET /sessions/{sessionId}/artifacts/{artifactId}` | One immutable artifact with its producing run and SHA.   |

Use the returned `nextCursor` with the same endpoint, factory, and filters.
The default page size is 25 and the maximum is 50. Sessions and runs list newest
first. Conversation defaults to `direction=before`. Use the returned
`resumeCursor` with `direction=after` to fetch messages added since the last
observed sequence, including after a complete or empty page.

## Session commands

Each write takes a UUID in the `Idempotency-Key` header.

| Endpoint                                                              | Scope                | Required intent                              |
| --------------------------------------------------------------------- | -------------------- | -------------------------------------------- |
| `POST /sessions`                                                      | `sessions:create`    | Title, prompt, repository, and named agent   |
| `POST /sessions/{sessionId}/follow-ups`                               | `sessions:follow-up` | Exact stage, artifact, version, and feedback |
| `POST /sessions/{sessionId}/clarifications/{clarificationId}/answers` | `sessions:clarify`   | Exact artifact, version, and answer          |
| `POST /sessions/{sessionId}/cancel`                                   | `sessions:cancel`    | The exact run to stop                        |

- Reuse the same key and body after a lost reply. Wallie rechecks current
  authority and returns the original receipt. Changing the intent under the
  same key returns `409`.
- Creation requires the published agent and writable repository covered by
  the grant. Equivalent browser and API requests under the same key converge
  when they select the same service execution configuration.
- Follow-ups and clarification answers include the displayed review revision.
  Answer an open specification question through its exact clarification
  endpoint. Review decisions open in the authenticated Workbench.
- A write receipt includes the canonical session and conversation links
  and the exact job or run IDs when available. The receipt records the
  original actor. OAuth records the consenting human separately.

## Review and availability

- A review reference identifies the current stage, artifact ID and version,
  producing run and attempt, and review revision. Open its link in the
  authenticated Review Workbench to take the human action. The link preserves
  that artifact and revision through sign-in. A superseded review opens its
  designated artifact read-only, with a link to open the current review.
- An artifact read returns its recorded stage and version, producing run and
  attempt, and exact checkpoint commit. Run coverage distinguishes unavailable
  artifact provenance and the expiry of retained transcript data.
- Message and artifact text is returned as sanitized HTML. Images render as
  labels. Source links use HTTPS paths, and private destinations, credentials,
  URL queries, and fragments are withheld.

| Status | Meaning                                                                     |
| ------ | --------------------------------------------------------------------------- |
| 400    | A parameter or cursor cannot be used for this request.                      |
| 401    | The request needs a live Wallie bearer credential.                          |
| 403    | The credential lacks the requested scope or factory access.                 |
| 404    | The requested resource is missing, deleted, or outside the approved scope.  |
| 409    | The admission expired, the intent is stale, or the operation key conflicts. |
| 410    | An authorized retained resource lacks readable content or provenance.       |
| 413    | The request body exceeded the supported size.                               |
| 415    | The command expected an application/json body.                              |
| 422    | The agent, repository, or factory configuration cannot admit the session.   |
| 429    | A workspace or principal quota applies. Wait for `Retry-After`.             |
| 503    | The read service is temporarily unavailable.                                |

## Outbound events

A factory manager can register a receiver in **Factory → Access → Event subscriptions**. Choose an active machine token or OAuth authorization with `sessions:read`. The subscription follows the exact factory, writer repository, service principal, and execution grant version bound to that authorization. Wallie shows the signing secret once when the subscription is created.

Configure the receiver, then choose **Verify endpoint**. Wallie sends an HTTPS POST with JSON fields `type` set to `wallie.subscription.verification` and `challenge` containing a random value. The receiver must reply with a 2xx status and return that value in the `Wallie-Verification` response header. The configured URL must use a public DNS host on port 443. Wallie re-resolves DNS and pins the connection for each request. Redirects are rejected.

For events, the receiver gets JSON with version `1`, stable event ID, event type, occurrence time, workspace, factory, session, and identifiers specific to the event. For example, `session.canceled` has the canceled run in `runId`. The receiver gets no conversation text, artifact content, trace data, or credentials. The event ID also appears in `Wallie-Event-Id` and the type in `Wallie-Event-Type`. If a session establishes its writer on the first Git input, creation and the initial start become eligible for delivery once that ownership is verified. The events retain their original occurrence times.

Verify `Wallie-Signature` by parsing `t=<unix-seconds>,v1=<hex>`. Compute HMAC-SHA256 with the signing secret as UTF-8 and the exact bytes of `<timestamp>.<eventId>.<raw HTTP body>`. Check equality in constant time before parsing or applying the body. Check the timestamp against a bounded clock-skew window and deduplicate on the stable event ID before applying side effects. Each retry has a fresh signature and the same event ID.

Use **Inspect deliveries** to see the delivery state, attempt count, HTTP status, and retry time. A timeout or process interruption can leave delivery unconfirmed even when the receiver applied it. Automatic and eligible manual retries are bounded. The current credential and grant must still allow sending after the connection is verified and before Wallie signs or writes the request. A send whose permission was already recorded may settle after revocation. Delivery history is retained for seven days.

The Node daemon sends directly. The native worker invokes the Node sender at `WALLIE_FACTORY_EVENT_DISPATCH_RELAY_URL`, which targets `/api/internal/factory-event-dispatch` on the Wallie application. Set the same dedicated `WALLIE_FACTORY_EVENT_DISPATCH_RELAY_SECRET` on the native worker and Node application. Both runtimes use the same durable delivery claims and authorization checks.

## Factory MCP

Connect a client to `/api/v1/workspaces/{workspaceId}/factories/{factoryId}/mcp` on the configured Wallie origin. The endpoint supports the 2026-07-28 and 2025-11-25 revisions of Streamable HTTP. Use a factory machine token or a registered OAuth client. OAuth clients request the exact MCP URL as their `resource` during authorization, code exchange and refresh, and use PKCE S256. The Bearer challenge links to the protected-resource metadata for that factory.

| Tools                                                                                                                                                          | Required scope       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `wallie_list_sessions`, `wallie_get_session`, `wallie_list_runs`, `wallie_get_run`, `wallie_get_artifact`, `wallie_read_conversation`, `wallie_review_handoff` | `sessions:read`      |
| `wallie_create_session`                                                                                                                                        | `sessions:create`    |
| `wallie_send_follow_up`                                                                                                                                        | `sessions:follow-up` |
| `wallie_answer_clarification`                                                                                                                                  | `sessions:clarify`   |
| `wallie_cancel_session`                                                                                                                                        | `sessions:cancel`    |

The endpoint fixes the workspace and factory. The tools accept the same request fields as their API operations, plus `idempotencyKey` on writes. Keep that UUID when retrying after disconnect or retrying the same intent through the API. Successful writes return the shared receipt, and changing its intent returns an idempotency conflict. API and MCP consume the same command quota. An HTTP 429 includes `Retry-After`.

Pass a session ID to `wallie_review_handoff` when a gate needs a human decision. To bind the handoff to an artifact you already saw, pass `expectedReview` with its stage ID, artifact ID, artifact version and review revision. The response returns `human_action_required` and a signed-in Workbench link for the exact review or pending question. The browser checks the current target and human authority when the reviewer acts.

MCP OAuth credentials are scoped to their exact MCP resource. API OAuth and event subscriptions use their own authorization. Factory credential or grant revocation takes effect on subsequent tool calls, including retries.

[MCP Streamable HTTP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) · [MCP Streamable HTTP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## Typed client and command-line examples

Build the standalone ESM client from the Wallie checkout. The compiled package runs on Node.js 20.3 or newer.

```sh
pnpm factory:client:build
pnpm --dir packages/factory-client pack --pack-destination /tmp
```

Install the resulting local tarball in a client project and import `FactoryClient` from `@wallie/factory-client`. The package derives its request and response types from Wallie’s versioned OpenAPI contract. Run `pnpm factory:client:generate` after changing that contract.

```ts
import { FactoryClient } from "@wallie/factory-client";

const client = new FactoryClient({
  baseUrl: wallieOrigin,
  workspaceId,
  factoryId,
  token: apiAccessToken,
});

const session = await client.getSession(sessionId);
const reviewUrl = session.review && client.toUrl(session.review.href);
```

Use a factory machine token or an API OAuth access token with the scope for the operation. The package retries a transport failure once by default with the same endpoint, request body and idempotency key. A received conflict or quota error is returned immediately as a `FactoryApiError` with status, code, and any `retryAfterSeconds`. Keep the original key and intent if you retry again after a disconnect. A new intent needs a new key.

Set `WALLIE_API_ORIGIN`, `WALLIE_WORKSPACE_ID`, `WALLIE_FACTORY_ID`, and `WALLIE_API_TOKEN` in the environment. The executable examples read the credential from the environment.

```sh
node examples/factory-cli.mjs create --title "Prepare a release" --prompt "Draft release notes" \
  --agent-id "$AGENT_ID" --repository-id "$REPOSITORY_ID" --idempotency-key "$CREATE_KEY"

node examples/factory-cli.mjs inspect --session-id "$SESSION_ID" --run-id "$RUN_ID"

node examples/factory-cli.mjs follow-up --session-id "$SESSION_ID" --stage-id "$STAGE_ID" \
  --artifact-id "$ARTIFACT_ID" --artifact-version "$ARTIFACT_VERSION" \
  --review-revision "$REVIEW_REVISION" --feedback "Include the migration steps" \
  --idempotency-key "$FOLLOW_UP_KEY"

node examples/factory-cli.mjs cancel --session-id "$SESSION_ID" --expected-run-id "$RUN_ID" \
  --idempotency-key "$CANCEL_KEY"

node examples/factory-cli.mjs conversation --session-id "$SESSION_ID" --resume-cursor "$RESUME_CURSOR"
```

Use the IDs from the create receipt and inspection result. Retain the exact artifact and review revision you inspected for follow-up or the exact run ID for cancellation. Pass `resumeCursor` from the last conversation response to resume after it. Machine scopes authorize these commands. Open the exact `review.href` in a signed-in browser when the stage requires a human decision.

Start the event receiver with `WALLIE_WEBHOOK_SIGNING_SECRET` and `WALLIE_EVENT_DIR` in the environment.

```sh
node examples/factory-event-receiver.mjs
```

The example listens on loopback port 8789 and receives `POST /wallie/events`. It handles the ownership challenge, verifies the signature over the raw body and records each verified event by its stable ID. A repeated delivery is acknowledged without creating another record. Use an HTTPS endpoint in front of the receiver to register it with Wallie.
