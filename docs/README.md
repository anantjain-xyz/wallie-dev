# Wallie Documentation

Start with [`AGENTS.md`](../AGENTS.md) for repository-wide commands and
conventions, then use this page to find the owner of the part of Wallie you are
changing. Read the narrowest relevant document before following links into the
implementation.

| If you need to…                            | Start here                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Understand how Wallie works                | [Architecture](architecture/architecture.md) and the contracts in [architecture/](architecture/)                                   |
| Deploy or operate Wallie                   | [Self-hosting](deployment/self-hosting.md), [deployment guides](deployment/), or the [AWS runbook index](deployment/aws/README.md) |
| Validate a change                          | [Verification](development/verification.md)                                                                                        |
| See what a past bug broke                  | [Bug-fix invariants](development/bug-fix-invariants/README.md)                                                                     |
| See which tests have caught a real mistake | [Good tests](development/good-tests.md)                                                                                            |
| Build a UI consistent with Wallie          | [Design contracts](design/) and the [design reference suite](development/verification.md#current-design-reference)                 |
| Measure performance                        | [Navigation benchmark](performance/navigation-bench.md) and [performance reports](performance/)                                    |

## Task map

| When you are changing…                                                                | Read                                                                       | Canonical implementation owners                                                         | Prove it with                                                                            |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Documentation navigation or ownership                                                 | [Documentation index](README.md)                                           | `docs/README.md`                                                                        | Structural review of links and owners                                                    |
| System boundaries, ownership, or dependency direction                                 | [Architecture](architecture/architecture.md)                               | `supabase/migrations/`, `src/lib/`, `src/app/api/`, `src/worker/`                       | The checks for every affected boundary                                                   |
| Session, stage, job, run, review, cancellation, or recovery behavior                  | [Pipeline and worker lifecycle](architecture/pipeline-worker-lifecycle.md) | `src/lib/pipeline/`, `src/lib/wallie/`, `src/worker/`, pipeline RPCs                    | Focused state tests, then `pnpm check`                                                   |
| Any state, transition, retry, lease, or idempotency rule                              | [State machines](architecture/state-machines.md)                           | The owners named in each section                                                        | A failing test for the invalid state first, then the focused suite                       |
| Prompt construction, agent credentials, events, artifacts, or runner behavior         | [Agent harness](architecture/agent-harness.md)                             | `src/lib/prompt-templates/`, `src/lib/agent-runner/`, pipeline processor                | Runner/processor tests and a sandboxed smoke run                                         |
| Execution budgets, usage provenance, cost totals, or exhaustion                       | [Execution budgets](architecture/execution-budgets.md)                     | `src/lib/execution-policy/`, execution-policy API, budget/usage RPCs and UI             | Adapter fixtures, budget races, cancellation, and UI proof                               |
| Agent model recommendations, the OpenRouter model catalog, or model pickers           | [Model catalog](architecture/model-catalog.md)                             | `src/lib/agent-config/`, `src/features/settings/model-catalog-picker.tsx`, catalog RPCs | Catalog pgTAP, refresher tests, and picker UI proof                                      |
| Persistent bots: ownership, conversation log, the bot turn queue, or the Wallie tab   | [Bots](architecture/bots.md)                                               | `supabase/migrations/`, bot RPCs, `src/features/bots/`, `src/app/api/bots/`             | `supabase/tests/bots.sql` via `pnpm check:db-tests`                                      |
| Bot turn runner: OpenRouter key, model, read tools, limits, or turn scheduling        | [Bots](architecture/bots.md#turn-runner)                                   | `src/lib/bots/`, `supabase/migrations/`, `src/worker/index.ts`, `cloudflare/index.ts`   | `pnpm test src/lib/bots`; `supabase/tests/bot_turn_runner.sql` via `pnpm check:db-tests` |
| Tables, RLS, grants, RPCs, migrations, Realtime, or generated database types          | [Database and RLS](architecture/database-and-rls.md)                       | `supabase/migrations/`, `src/lib/supabase/`                                             | Local schema/identity proof plus `pnpm check`                                            |
| Delivery policy configuration and PR verification identity                            | [Delivery policy](architecture/delivery-policy.md)                         | `src/lib/delivery-policy/`, delivery-policy API, verification RPCs                      | Policy/RLS fixtures and settings browser proof                                           |
| Retained run content, private exports, or cleanup                                     | [Run retention and exports](architecture/run-retention-and-exports.md)     | `src/lib/run-retention/`, `src/lib/run-exports/`, and catalog RPCs                      | Export restart, tenant access, and cleanup tests                                         |
| Review readiness, blocker sources, and bounded PR diffs                               | [Review evidence](architecture/review-evidence.md)                         | `src/lib/pipeline/pr-readiness.ts`, review-evidence routes, session detail UI           | UI state tests and desktop/390px browser proof                                           |
| Sandbox connection, capability, provider, acquisition, cancellation, or cleanup       | [Sandbox provider contracts](architecture/sandbox-provider-contracts.md)   | `src/lib/sandbox/`, sandbox connection/capability services                              | Contract tests plus a real provider capability check                                     |
| Worker deployment, heartbeat, stall, reconciliation, reaping, or operational recovery | [Worker operations](deployment/worker-operations.md)                       | `src/worker/`, worker-facing RPCs, maintenance service                                  | Worker logs and durable job/run/sandbox receipts                                         |
| Test strategy, CI evidence, or the pre-PR gate                                        | [Verification](development/verification.md)                                | `package.json`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/`        | The claim-matched command described there                                                |
| The iOS app shell or its TestFlight upload                                            | [iOS shell](../mobile/README.md)                                           | `mobile/`, `.github/workflows/ios.yml`                                                  | The `iOS` workflow's simulator build                                                     |
| Production deployment or self-hosting                                                 | [Self-hosting](deployment/self-hosting.md)                                 | `.env.example`, `src/env/`, `wrangler.jsonc`, Supabase migrations                       | Deployment smoke test plus worker heartbeat                                              |
| Accessible composite controls and overlays                                            | [Accessibility primitives](design/accessibility-primitives.md)             | `src/components/ui/`                                                                    | Focused component tests and keyboard/browser proof                                       |
| Surfaces, glass controls, radii, and the page colour                                  | [Liquid Glass](design/liquid-glass.md)                                     | `src/app/globals.css`, `src/components/ui/glass.tsx`, `src/components/ui/button.tsx`    | `src/app/theme-accessibility.test.ts` and visual proof with and without WebGL2           |
| Product telemetry or performance measurements                                         | [Telemetry](performance/telemetry.md)                                      | `src/lib/telemetry/`, analytics components, performance tests                           | Unit tests plus the relevant runtime measurement                                         |
| Logged-in navigation timing                                                           | [Navigation benchmark](performance/navigation-bench.md)                    | `scripts/bench-navigation.mjs`, `e2e/navigation-bench.benchmark.spec.ts`                | `pnpm bench:navigation`                                                                  |
| Typography roles and small-text rules                                                 | [Typography](design/typography.md)                                         | Typography utilities and the custom ESLint rule                                         | `pnpm lint` and responsive visual proof                                                  |

## Document roles

- `AGENTS.md` is the compact agent-facing map. It should route to deeper
  contracts instead of accumulating their full implementation detail.
- `README.md` explains the product, repository, and end-to-end setup to a new
  contributor.
- The topic folders above own durable architecture, lifecycle, verification,
  design, and operational contracts.
- Use lowercase, hyphenated filenames for guides. Use `README.md` for directory
  indexes.
- Code, migrations, generated types, and executable tests remain the source of
  runtime truth. When behavior changes, update its owning document in the same
  pull request.

Core architecture and operations documents describe invariants and repair
paths. The AWS rollout documents also preserve dated deployment evidence and
replay steps; their historical resource and permission details are not a live
inventory or current deployment policy.

## Reading order

1. Read `AGENTS.md` and the one task-specific document from the table above.
2. Follow its links to the semantic owner in code or SQL.
3. Inspect nearby tests before changing the owner.
4. Run the narrowest proof while iterating.
5. Finish with the full proof required by [Verification](development/verification.md).
