# Bots

A bot is a persistent assistant that one workspace member chats with. Each
member gets a default bot, shown as "Wallie". Later it will read and drive that
member's sessions. This document covers the database layer added in migration
`20261220203500_bots.sql`: who can see a bot, how its conversation is stored,
and how the worker runs a bot turn.

In code and schema the noun is `bot`. "Wallie" is only the default bot's display
name; `src/lib/wallie/` is the stage-running agent, not a bot.

## Ownership and privacy

- `public.bots` has one row per bot. `owner_member_id` is a human
  `workspace_members` row in the bot's workspace (`bots_workspace_refs`), and
  it never changes. A bot is deleted with its owner's membership row or its
  workspace.
- A bot is private to its owner. `internal.can_access_bot(bot_id)` is true only
  when the caller is the active human member who owns the bot. Workspace owners
  and admins get no extra access, and nothing in v1 shares a bot. A bot never
  exceeds its owner's access: when the member is deactivated, they can no
  longer read the bot and the worker stops running it.
- At most one default bot per owner and workspace
  (`bots_one_default_per_owner`). More non-default bots per owner are allowed
  by the schema for later.
- `name` is 1–80 trimmed characters with no control characters, `instructions_md`
  at most 20,000 characters, `status` is `active` or `archived`.

## Access surface

All three tables have RLS on. `authenticated` has `SELECT` only, through owner
policies (`bots_owner_read`, `bot_messages_owner_read`, `bot_turns_owner_read`).
On `bot_turns`, members read every column except `attempt_id` and `lease_id`,
the worker's fencing tokens; an RLS-client read must name its columns. No role,
not even `service_role`, can insert, update, or delete these tables directly.

| RPC                                                                                                       | Caller          | Contract                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ensure_my_bot(p_workspace_id)` → `bots`                                                                  | `authenticated` | Returns the caller's default bot whatever its status, creating it on first use. Requires active human membership (`42501`).                                                  |
| `post_bot_message(p_bot_id, p_body_md, p_request_id)` → `bot_messages`                                    | `authenticated` | Owner only (`42501` otherwise). Appends a user message, idempotent on the request id (`P0005` for different input). Refuses archived bots (`P0003`) and deleting workspaces. |
| `claim_bot_turn()` → turn, attempt and lease ids                                                          | `service_role`  | Recovers expired leases, then claims the oldest ready queued turn. No row when nothing is ready.                                                                             |
| `heartbeat_bot_turn(p_turn_id, p_attempt_id, p_lease_id)` → `timestamptz`                                 | `service_role`  | Extends the lease by 90 seconds, capped at the attempt deadline. Null means stop.                                                                                            |
| `append_bot_turn_message(p_turn_id, p_attempt_id, p_lease_id, p_request_id, author, kind, body, payload)` | `service_role`  | Appends a `bot` or `system` message under a live lease, idempotent on the request id. `PT409` when the lease is lost.                                                        |
| `finish_bot_turn(p_turn_id, p_attempt_id, p_lease_id, p_status, tokens, cost, error)` → `boolean`         | `service_role`  | Finishes the attempt as `succeeded` or `failed`. False when the lease is lost.                                                                                               |
| `recover_expired_bot_turns(p_limit)` → `integer`                                                          | `service_role`  | Requeues, supersedes, or fails running turns whose lease expired. `claim_bot_turn` runs it too.                                                                              |

## Messages

`public.bot_messages` is the bot's conversation log. It is append-only: the
`preserve_bot_messages` trigger refuses updates, and deletes unless the bot
itself is gone.

- `sequence` is gapless and increasing per bot. It is allocated from
  `bots.last_message_sequence` under the bot row lock.
- `author` is `user`, `bot`, or `system`; `kind` is `message`, `tool_step`,
  `card`, or `notice`. A user message is always a `message`. A `message` has a
  non-blank body; other kinds may have an empty body and carry `payload`.
- `body_md` is at most 16,000 characters. `payload` is a JSON object of at most
  32 KiB.
- Every message has a `request_id`, unique per bot. Repeating an append with
  the same request id and input returns the stored message.
- `turn_id` links a message to a turn of the same bot. A user message points at
  the queued turn that will answer it; a bot message at the turn that wrote it.
  System messages may have no turn.

## Turns

`public.bot_turns` is the leased queue. A turn is one wake of the bot: build
context from the log, run the model's tool loop, append messages, finish. It
runs on the worker, not in a sandbox. `wake_reason` records why the turn was
created (`user_message` or `session_event`); a turn reads the whole log, so
messages that arrive while it is queued join it.

```text
queued ──claim──▶ running ──finish──▶ succeeded | failed
   ▲                 │
   └──lease expired──┤──lease expired, bot already has a queued turn──▶ canceled (superseded)
                     ├──lease expired on attempt 3──▶ failed (lease_expired)
                     └──heartbeat sees revoked authority──▶ canceled (authorization_revoked)
```

Invariants, enforced by constraints and unique indexes:

- At most one `queued` and one `running` turn per bot. Posting reuses the
  queued turn, or enqueues one, also while another turn is running; the queued
  turn runs after it. Every enqueue holds the bot row lock.
- Claim never starts a turn for a bot that already has a running turn, is
  archived, whose owner is inactive, or whose workspace is being deleted. Such
  turns stay queued.
- Turns are claimed in `queued_at` order. A requeued turn keeps its place.
- A running turn has an attempt id, a lease id, a lease expiry, and a deadline.
  Each claim starts a new attempt: fresh ids, a 90-second lease, a 15-minute
  deadline. Heartbeats cannot extend past the deadline.
- Heartbeat, append and finish match the turn, attempt and lease ids and an
  unexpired lease. A worker that lost its lease, or holds an earlier attempt's
  ids, cannot write.
- At most 3 attempts. Recovery requeues an expired turn with attempts left. If
  the bot already has a queued turn, the expired turn is canceled as
  `superseded` instead, because the queued turn reads the same log. After the
  third expiry the turn fails with `lease_expired`.
- `finished_at` is set exactly when the status is final. `failed` and
  `canceled` turns carry an `error_code`; `error_detail` is at most 2,000
  characters and is shown to the owner, so the worker must not put secrets in
  it.
- `input_tokens`, `output_tokens` and `cost_usd` are what the finishing attempt
  measured. Null means unavailable, never zero, as in
  [Execution budgets](execution-budgets.md). Usage of attempts that lost their
  lease is not recorded.

Lock order is the bot row, then the turn row, for posting, appending and
recovery. Claim and finish lock only the turn row.

## Realtime

`bot_messages` and `bot_turns` are in the `supabase_realtime` publication.
Realtime applies RLS, so only the owner receives changes, and `bot_turns`
payloads omit the fencing columns.

## Verification

```sh
supabase db reset
pnpm check:db-tests supabase/tests/bots.sql
```

`supabase/tests/bots.sql` covers owner-only reads, refused direct writes,
provisioning and posting idempotency, claim order and eligibility, lease
fencing, recovery, and the append-only log.
