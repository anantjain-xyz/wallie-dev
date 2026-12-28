# Connector outbound delivery

Connector replies and edits are durable operations on an existing session
conversation source. The source namespace is the mapped resource UUID. The
thread key is the provider's immutable conversation object ID. The resource,
source, and session must belong to the same factory.

- Provider-specific handlers enqueue notices with stable logical keys. A
  replay preserves the original receipt UUID and stored payload. Adapters use
  that UUID as their provider idempotency or correlation key across writes and
  observations.
- An edit names its preceding confirmed receipt on the same source. That
  receipt supplies the provider reply ID. One unfailed successor per receipt
  keeps later edits from racing earlier ones.
- An optional verified actor link retains the initiating human or service in
  the receipt. The worker obtains send authority from the live connector
  installation, mapping, and credential.

## Worker recovery

| State               | Worker behavior                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queued              | Claim one send permit for the installation and confirm its exact authority immediately before provider I/O.                                                                        |
| Unknown             | Claim an observation permit for the same correlation key. A verified reply ID completes the receipt. Only definitive absence allows a new write.                                   |
| Blocked             | Wait for the mapping or credential to recover. A provider credential rejection requires a new installation generation. Resume observation when an earlier write remains uncertain. |
| Delivered or failed | Retain the final receipt. A confirmed reply ID can serve as the next edit target.                                                                                                  |

A permit authorizes transport once. Only successful authorization counts toward
the attempt limits, and a provider rate limit gives that attempt back: the
provider limited the installation, not the message. Expiry before authorization
is a known pre-write failure.
An authorized send with no settlement becomes unknown.
If the installation or mapping changed during an attempt that found no usable
credential, the receipt waits for the mapping or credential without requiring a
new installation generation.
Observation has its own bounded attempts. Its lease, a provider rate limit, or
credential repair cannot convert uncertainty to a write. An inconclusive
provider lookup should stay unknown, including an eventually consistent miss.
Linear answers a refused GraphQL request with HTTP 400 as well as 429. The
Linear adapter treats a write as refused only when every error in that response
has the same known code and there is no data. Any other failed write stays
unknown. A rate limit without `Retry-After` waits five minutes.

The worker processes one in-flight permit per installation and honors the
installation's shared, bounded cooldown. Sending and observation have separate
retry limits within the original 24-hour deadline. Diagnostics retain the
attempt kind, generation, revision, and a closed result code. They omit provider
response bodies and secrets.

The Node worker polls each provider's receipts every two seconds, next to the
Slack mention and review action inboxes (`src/worker/connector-drains.ts`). Each
queue runs one drain at a time and continues until nothing is ready. Shutdown
settles the receipt already held and claims no more. Cloudflare maintenance
drains each provider once a minute for up to 10 seconds, so a notice there can
still wait about a minute.

A rate limit never ends a message; only its deadline bounds the wait. The first
limit keeps the provider's delay. Each further limit in a row for the same
installation waits at least 30 seconds longer, up to two minutes, and any other
answer starts over. The count is `limits_in_a_row` on the cooldown row, so all
workers share it, and the settle functions compute the wait. After a cooldown,
messages that waited behind it go before the one that met the limit.

Slack mentions use the same rule for each Slack team, app and method. The added
wait is shortened when it would pass the mention's 15-minute deadline.

When another worker briefly holds the installation lock, the worker asks for
authority again for about a second instead of leaving an unauthorized 45-second
lease.

Provider integrations supply a `ConnectorOutboundAdapter` with `send` and
`observe` functions and invoke `drainConnectorOutboundDeliveries` in their
maintenance entry point. Adapters use the exact credential reference and
material revision, honor the provided abort signal, and report `not_sent` only
when they can establish that no write took place. Existing factory event
webhooks still use subscriber-side deduplication on their event IDs.
