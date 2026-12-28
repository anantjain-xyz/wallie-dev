# Serial factory definition compiler

`compileFactoryDefinition` turns a structured value or JSON file into a serial workflow bundle. Both inputs support schema versions 1 and 2. Stage order comes from the `stages` array. Keep a stage's UUID when renaming or moving it.

## Input and component resolution

This example uses `default` and `team/service` as aliases in the caller's catalog.

```json
{
  "schemaVersion": 1,
  "kind": "serial",
  "pipeline": "default",
  "repository": "team/service",
  "writableRepositories": ["team/worker"],
  "readContextRepositories": ["team/engineering-docs"],
  "sandboxProvider": "vercel",
  "agent": {
    "provider": "codex",
    "model": "gpt-6.3-astra",
    "stallTimeoutMs": 900000,
    "maxRetries": 3
  },
  "stages": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "slug": "design-review",
      "name": "Design review",
      "anyoneCanApprove": true,
      "promptTemplateMd": "Review {{session.prompt}}."
    }
  ]
}
```

The caller supplies eligible pipelines, repositories, execution and delivery policy revisions, skills, tools, active human approvers, and sandbox providers. The compiler resolves an exact ID first, then a unique alias inside the workspace. It uses the existing pipeline, agent, and sandbox settings schemas and checks the chosen model and effort. A delivery policy revision must belong to the chosen pipeline.

| Repository field          | Purpose                                  |
| ------------------------- | ---------------------------------------- |
| `repository`              | Default writable repository              |
| `writableRepositories`    | Optional alternate writable repositories |
| `readContextRepositories` | Optional read-only context repositories  |

Each repository must belong to the factory and its active GitHub installation.
The default is required. The compiler rejects duplicate references across the
three fields after resolving aliases. It sorts both optional lists by stable ID
and omits empty lists from the compiled bundle.

Publication checks the default writable repository. To qualify an alternate,
select it in **Sandbox capability** and run the check for the saved definition.
Session creation and execution require a current capability check for the
selected repository, sandbox connection, and agent configuration.

The optional `implementationAgent` field selects an immutable prompt revision
UUID from the factory's agent catalog. The compiler embeds its agent ID,
revision ID, static instructions, and digest. Omission preserves the default
implementation agent's initial empty instructions. Provider and model settings
remain in `agent`.

The `skills` array selects up to 20 immutable skill revision UUIDs from the
same factory. The compiled serial definition binds those revisions to its
implementation agent. Draft validation, publication, and new session admission
require each revision to remain available and unrevoked.

Wallie's built-in skills are a factory's own rows, written by
`internal.provision_factory_builtin_skills()` when the factory is created. A
migration that changes their text calls it for every factory: it appends the
new text as the next revision of a built-in skill whose newest revision is still
Wallie's. A skill whose newest revision is manual or from a repository was edited
and is left alone. The old revision stays available, so definitions and pinned
sessions keep it. To move a definition forward, a manager selects **Use
revision N** next to the skill in the definition editor, then tests and publishes
the draft. The editor offers this for any selected skill with a newer available
revision.

Execution loads the pinned revisions and verifies their SHA-256 digests before
adding their literal text to the attempt prompt. Wallie onboarding skills and
manager-authored instructions use the trusted prompt boundary. Repository
snapshots retain their declared source and enter through the untrusted boundary.
Retries use their original revision IDs after an edit or revocation. The run
inspector reads the exact revisions from the execution manifest.

Version 2 adds a required `scorerRevisionIds` array with up to 32 immutable
revision UUIDs from the same factory. An empty array opts out of scoring.
Compilation normalizes and sorts the UUIDs and rejects duplicates or
unavailable revisions. Draft storage and activation enforce the same scope.
Version 1 definitions omit the field and retain their original canonical
bytes. See [Scorer revisions and results](factory-definition-records.md#scorer-revisions-and-results).

## Stage runtime overrides

A stage can run on a different harness or model than the definition agent.
Add an optional `agent` object to the stage:

```json
{
  "id": "22222222-2222-4222-8222-222222222222",
  "slug": "build",
  "name": "Build",
  "agent": { "provider": "claude-code", "model": "claude-sonnet-4-6", "effort": null }
}
```

The override has exactly `provider`, `model`, and `effort`. It replaces all
three for that stage. Effort isn't inherited: an omitted or `null` effort uses
the harness default. Stall timeout and retries stay on the definition agent.

`agent.maxTurns` is a legacy field. Runs are not turn-capped, so the compiler
accepts and preserves it only to keep revisions stored with it byte-stable; it
has no effect.

`agent.concurrencyLimit` is also legacy. The concurrency limit is a workspace
setting (Workspace → Integrations → Run concurrency, stored in
`workspace_agent_config`) that the job claim applies to every job in the
workspace. The compiler still accepts and validates the field (1–20) and
preserves it when present, so older revisions keep their digests and can be
republished or rolled back; nothing reads it.

The compiler validates each override with the same model and effort rules as
the definition agent. It drops an override that matches the definition agent's
provider, model, and effort. The compiled stage omits `agent` when it has no
override, so existing definitions keep their canonical bytes and digest.

At run time `resolveStageAgent` picks the runtime. Precedence:

1. A session's routed execution, which applies to the whole session.
2. The stage's override.
3. The definition agent.

The worker, queued-run stamps, and readiness checks all resolve the stage that
runs. Approval stamps the next stage's runtime. Rejection, retry, and follow-up
stamp the reviewed stage's runtime.

The compiler enforces these restrictions:

- With a service credential binding, an execution grant, or MCP bindings, an
  override must keep the definition agent's provider. It may use another model.
  With an OpenCode credential binding, the model must keep the same provider
  prefix (the text before `/`).
- A definition can't combine `modelRouting` with a stage override.

A revision with a stage override can't be a benchmark comparison candidate. A
trial replays one stage on the definition agent, so the comparison would not
describe the revision.

Publication, session creation, and the execution-profile view require a
current capability check and a usable credential for each distinct provider
and model. Start a check for a stage runtime by passing `runtime` (or the
`agentProvider` and `agentModel` query parameters) to the capability-check API.
Without it the API checks the definition agent. When the runtimes use more than
one harness, activation scopes each agent probe as `<agent provider>:<probe>`,
so it applies only to checks for that provider. A single harness keeps plain
probe names.

The compiler trims provider and model values like the definition agent's, so
stored overrides never carry surrounding whitespace.

In the definition editor each stage has a **Runtime** choice: **Use factory
default**, or **Choose a runtime for this stage**, which shows the same agent
provider, model, and reasoning effort controls as the definition agent.
Returning to the default removes the stage's `agent` key. The control states
the routing and single-harness restrictions above before validation, and shows
diagnostics at `["stages", i, "agent", ...]` under the matching control. The
saved definition's sandbox check shows one row per runtime, each with its own
status and check action, and the execution profile shows readiness for each
stage runtime. See [Factory definition activation](factory-definition-activation.md).

A worker released before stage runtimes can't read a revision that has one, and
a session keeps its pinned revision. Deploy the web app and every worker (Node
and Cloudflare) before publishing a definition with a stage runtime. Definitions
without one keep their bytes, so they run on old and new workers alike.

## Stage order and prompt references

- Stage prompts can reference artifacts from earlier stages. Shared operating rules can reference any stage. A conditional such as `{{#if artifact.previousStages.design-review}}…{{/if}}` lets shared rules wait until the artifact exists.
- A stage with `anyoneCanApprove: false` and an empty approver list uses Wallie's existing owner and admin approval policy. Explicit approver IDs must resolve to eligible workspace members when the definition is published. Approvers who leave later stay in the immutable definition but are ignored; once none of them is an active member, the owner and admin policy applies.
- The compiler resolves these references to stage UUIDs and preserves prompt text. At execution, the existing renderer receives classified configuration and separately classified session, repository, feedback, and artifact values.
- Named-agent instructions are static text. Template tokens in those
  instructions remain literal and introduce no artifact dependencies.
- Invalid candidates return diagnostics with a field path, code, and message. Diagnostics identify missing or ambiguous components, unsupported options, duplicate stages, and unreachable stage references.

## Canonical bundle

The bundle replaces aliases with stable IDs. The compiler sorts and deduplicates skill, tool, and approver ID sets. Canonical JSON sorts object keys and preserves array order and string contents. File formatting and object key order produce the same digest when the resolved configuration is equivalent. Stage order contributes to the digest.

`canonicalDigest` is the lowercase SHA-256 of the exact UTF-8 bytes in `definitionJson`. The records migration checks those bytes at persistence. See [Factory definition records](factory-definition-records.md).

Compilation uses the supplied catalog without external calls. [Publication and activation](factory-definition-activation.md) verify current authority. [Session input records](factory-session-inputs.md) capture the active revision at admission and the exact inputs used by each attempt.

## Typed workflow graphs

`compileWorkflowGraph` compiles version 1 graph definitions to canonical JSON and a SHA-256 digest. Nodes, edges, and grant declarations are ordered by stable ID. The caller supplies the eligible agent prompt revisions, approvers, and grant revisions for the factory.

| Node                                        | Transitions                                                                                           |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Agent, deterministic step, human gate, join | At most one forward successor                                                                         |
| Route                                       | A choice among distinct destinations, with at least one forward option                                |
| Branch                                      | Two or more isolated agents, including at least one required agent. Every result feeds the same join. |

- Every node must be reachable from the entry through forward edges. Forward edges form a directed acyclic graph.
- A loop returns to its route or an ancestor. Each loop limit applies across the root execution, including re-entry and recovery. Multiplying the node count by one plus the total allowed loop traversals must fit within 1,024 visits.
- A join receives the named results of one branch. Its inputs retain the identity and required status of each branch edge.

## Workflow execution receipts

The service can enroll a root session with a registered workflow graph revision. Enrollment requires that revision to match the session's pinned definition and its digest. The execution retains those pins and the workflow digest.

- Mutations check workspace and factory admission, then lock the root session and the workflow execution. Descendant commands take session, job, and run locks after the root locks.
- A worker writes with the generation and its ownership token. A handoff advances the generation, rotates the token, and retains accepted results and transition receipts. Restart reads and enrollment replays exclude the token.
- Admission requires the exact successful result from the preceding occurrence. Replaying a request returns the same receipt and target occurrence.
- Restart reads occurrences, results, and ready edges in one snapshot. An active workspace and factory can advance an edge with a successful source result until its transition receipt is recorded.

## Guarded workflow steps

A graph execution pins the compiled graph revision and its base factory definition. Validation, checkpoint, and human gates require the exact run that supplied the checkpoint intent. The deterministic executor follows the registered graph’s ordered next edges.

| Step       | Evidence for advancing                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| Validation | Required harness results or browser receipts, with their accessible assets, for the exact commit and validation tree |
| Policy     | The pinned execution policy with budget available                                                                    |
| Checkpoint | An adopted publication and its exact retained source receipt                                                         |
| Human gate | A current approval of the exact artifact under the pinned approver policy                                            |

Pending evidence and open blockers leave the occurrence available for recovery. Success records the verified result before admitting a successor. A recovery handoff issues a fresh token and continues from the original result or transition.

## Bounded route decisions

Route nodes use stable destination IDs and a pinned confidence threshold. The compiled policy declares each route's proposal allowlist, one escalation path, and root-wide visit and loop limits.

| Proposal                                                                 | Outcome                                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Allowed destination with sufficient confidence                           | Record the exact route decision and admit that destination    |
| Allowed destination below the threshold or an unresolved proposal        | Use the configured forward fallback or record a clarification |
| Unknown destination, exhausted limits, or a grant outside the root scope | Reject without admitting work                                 |

The worker accepts bounded JSON with a destination, confidence, and reason, or an explicit unresolved reason. The reason is evidence text. The configured policy supplies every destination and permission.

Admission checks the current grant and execution budget under the root lock. It records the decision before creating a target occurrence in the same transaction. A clarification retains the decision without creating a target. An exact retry returns the original receipt across ownership changes. A changed proposal for the same occurrence conflicts with the retained decision.

## Delegated child sessions

- A declared agent target pins an activated definition revision and its digest. Delegation requires the exact routed occurrence and the parent’s accepted checkpoint.
- The child keeps the parent’s repository and receives only the repositories, tools, and credential authority allowed by the inherited grant and pinned profile.
- One transaction records the child, its frozen Git input, its queued job, and the first root attempt reservation. An exact retry returns the original child.
- The root shares child, concurrency, attempt, token, and spend limits across descendants. Retired claims that never started release their holds. Started attempts retain actual usage or a conservative debit while usage is unavailable. A trusted late receipt can reconcile its exact attempt.
- Children can retain private checkpoints. The parent owns canonical pull request publication.
- A child advances its agent occurrence after final approval of the exact artifact attached to its current adopted checkpoint. The resulting receipt preserves the child checkpoint identity. Any parent approval still follows its own gate.
