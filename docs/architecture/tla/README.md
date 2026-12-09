# Session lifecycle TLA+ model

`SessionLifecycle.tla` models one Wallie session: its phase, its job queue, its
runs, its artifact pointer, and the pending-review gate. Each action is one
database transaction and transcribes the guards of the RPC named in its comment,
as applied by every migration in `supabase/migrations/`. Stale workers and the
stall detector are covered. Linear rerouting, workflow joins, execution budgets,
leases, deadlines, and sandbox cleanup are left out. Re-run TLC after changing
the session, job, or run RPCs.

## Run it

Java 17 or later is required. From the repository root:

```bash
pnpm check:tla
```

`scripts/tla/run-tlc.sh` downloads the pinned `tla2tools.jar` into the
git-ignored `.wallie/tla/` and checks its SHA-256 before running TLC. It then
runs two configurations:

| Configuration                  | Expected result                                       |
| ------------------------------ | ----------------------------------------------------- |
| `SessionLifecycleMustFail.cfg` | Violates `NoReviewWhileGenerating` (TLC exit code 12) |
| `SessionLifecycle.cfg`         | No error                                              |

To run one configuration:

```bash
scripts/tla/run-tlc.sh SessionLifecycle.cfg
scripts/tla/run-tlc.sh --expect-violation NoReviewWhileGenerating SessionLifecycleMustFail.cfg
```

`TLC_WORKERS` sets the worker count (default: all cores). `TLC_JAVA_OPTS` passes
extra JVM options.

## The must-fail check

A model can pass because it no longer reaches the states an invariant guards.
`SessionLifecycleMustFail.cfg` sets `ClearGateOnStart = FALSE`, which replays
the race that `20261219140000_clear_review_gate_on_attempt_start.sql` closed. TLC
must find a `NoReviewWhileGenerating` counterexample. The check fails if TLC
passes, reports a different violation, or exits with any other error.

## CI

The `TLA+ Model Check` workflow (`.github/workflows/tla.yml`) runs both
configurations on pull requests and main pushes that change
`supabase/migrations/`, this directory, `scripts/tla/`, or the workflow. It can
also be started manually. It is not a required check.
