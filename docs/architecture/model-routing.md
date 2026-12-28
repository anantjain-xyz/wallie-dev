# Model routing policies

Use the Model routing controls or JSON mode in **Factory → Runtime & Releases** to configure an optional `modelRouting` policy. The policy is part of the factory definition’s canonical digest. Publishing a draft creates an immutable revision. Shadow routing records the recommended configuration while production execution uses the factory’s admitted profile.

| Field           | Contract                                                                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`       | `1` decides once per session, from the first selected stage's slug. `2` decides once per stage, from each stage's own slug (see [Choosing session or stage scope](#choosing-session-or-stage-scope)).                 |
| `taskClasses`   | Give each class a stable UUID, unique lowercase slug, and display name. Rules match the UUID.                                                                                                                         |
| `rules`         | Array order survives compilation and publication. Each rule has its own UUID and references one class. A class can have one rule.                                                                                     |
| `configuration` | Use the exact benchmark experiment ID, definition revision ID, qualification ID, canonical model key, harness, and worker runtime. The agent UUID must match the referenced definition’s pinned implementation agent. |
| `onUnavailable` | Escalate or try one explicitly qualified fallback under the same constraints. Escalate if the fallback is unavailable or fails those constraints.                                                                     |
| `onUnmatched`   | Escalate or try one explicitly qualified fallback with its own constraints. Escalate if that fallback is unavailable or fails those constraints.                                                                      |

A model key is accepted in every form a benchmark candidate can have. That includes OpenRouter keys such as `openrouter/deepseek/deepseek-chat-v3.1`, whose model ID contains a slash. The benchmark [provider registry](qualified-benchmark-replay.md) decides which keys those are. OpenRouter variants (`:free`) and aliases (`~vendor/...`) are refused.

The compiler resolves primary and fallback configurations against frozen candidates and digest-verified definitions in the same factory. The frozen configuration records compatibility. A policy can exist before its benchmark has produced usable outcome evidence.

## Evidence requirements

| Field               | Value                                                                            | When evidence is unavailable                           |
| ------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `qualityFloorBps`   | Required quality floor from 0 to 10,000 basis points.                            | Treat the configuration as unavailable.                |
| `minResolvedTrials` | Required sample of 2 to 10,000 resolved trials.                                  | Treat the configuration as unavailable.                |
| `maxMeanCostUsd`    | Mean measured or priced cost ceiling in USD. Set to `null` to omit the ceiling.  | If configured, treat the configuration as unavailable. |
| `maxLatencyMs`      | Latency ceiling in milliseconds. Set to `null` to omit the ceiling.              | If configured, treat the configuration as unavailable. |
| `minConfidenceBps`  | Confidence floor from 0 to 10,000 basis points. Set to `null` to omit the floor. | If configured, treat the configuration as unavailable. |

Missing evidence follows `onUnavailable`. A configured zero floor or cost ceiling still requires a measured value. For cost, priced evidence counts as available: a trial's measured tokens times the price pinned when its comparison was frozen (see [model prices](./benchmark-suites.md#model-prices)). Estimated cost remains unavailable. Shadow admission uses the full eligible cohort. The evidence must identify a frozen scorer, or the experiment must have exactly one. Admission checks the p95 of measured trial runtimes when a latency ceiling is configured. The current benchmark facts have no confidence measure, so a configured confidence floor makes the configuration unavailable.

## Admission receipts

- The first selected stage’s slug comes from the pinned factory definition. Admission matches that slug to a configured task class. An absent match follows `onUnmatched`. An ambiguous match escalates.
- Admission checks the exact candidate’s current capability profile and the session’s scoped credential authority. It records the result, policy revision and digest, rule, and candidate identity before it queues the first run.
- Each attempt manifest links to the original admission receipt. Publishing a later policy or retrying a run preserves that receipt. The manifest’s model and worker runtime continue to describe actual execution.

## Stage-scoped routing decisions (storage)

The database can store routing decisions per stage. Only a version 2 policy writes this scope (see [Stage-scoped admission](#stage-scoped-admission)). Every version 1 admission, and every existing session, uses the session scope described above.

- `session_factory_admission_inputs.routing_scope` is `session` by default. In session scope, the admission's single decision and execution apply to every stage. Existing sessions keep this scope permanently.
- In `stage` scope, `session_factory_stage_routing_decisions` holds one immutable row per routed stage. Each row has the stage's 1-based position in `selected_stage_ids`, its pinned slug, the decision and execution, and any canary assignment. The decision, execution and canary checks match the admission columns. A session can have at most one canary-eligible stage. Only the service role can read the table, and nobody can write to it directly. Rows are deleted only when their session or workspace is purged.
- Each decision row must name its admission's exact activation, which must be stage-scoped. Its position must hold its stage in `selected_stage_ids`, and its slug must equal that stage's pinned slug exactly. A routed execution and a canary baseline execution must each carry an object `configuration` and a non-blank `benchmarkCandidateKey`.
- `session_factory_routing_overrides.stage_id` scopes an override to one routed stage. A session has at most one override per stage, and at most one session-wide override (`unique nulls not distinct (session_id, stage_id)`). The scope of the admission decides which overrides apply:
  - In session scope, only an override with a null `stage_id` applies, to the whole session, as before. An override with a stage is ignored.
  - In stage scope, an override applies only when its `stage_id` equals the decision's stage. An override with a null `stage_id` is ignored.

  `session_attempt_manifests.routing_decision_stage_id` records which stage decision an attempt ran under.

- The routing readers take an optional stage. When no stage is given, they use the session's current stage. In session scope, the routing lookup returns the same execution for every stage. The runtime of an unrouted session can still differ by stage: a stage with its own runtime uses it, and other stages use the definition agent. In stage scope, the effective runtime is resolved in this order:
  1. The stage's routing decision: a stage-scoped override for that stage, then the decision's execution, then its canary baseline.
  2. The stage's own runtime override.
  3. The definition agent.

  `internal.session_stage_runtime(session, stage)` reports which of these sources applies (`routing`, `stage` or `definition`). The stage is a required second argument. A null stage means the session's current stage.

- The execution paths resolve routing for the stage they act on, not the session's current stage:
  - Worker claims filter on the routed worker runtime of the job's stage.
  - Attempt start checks the claimed worker runtime, harness and model against the attempt stage's routing. An unrouted stage with its own runtime is checked against that runtime. Workflow join and repository validation attempts pass the stage they start.
  - Run pinning uses the run's stage. An attempt manifest under stage scope links the decision of its stage (`routing_decision_session_id` and `routing_decision_stage_id`), and links nothing when that stage has no decision.
  - Approval stamps the next stage's runtime. Rejection and enqueue stamp the runtime of the stage they queue.
  - Provider and MCP credential resolution check the run against the effective runtime of its stage, in both scopes: the stored routed execution when there is one, otherwise the stage's or definition's runtime. A run on any other provider or model is refused (`42501`).

- The inspection and analytics readers also use the run's stage in stage scope.
  - Run Inspector shows the decision of the attempt's stage, through the manifest's `routing_decision_stage_id`, and adds the stage's `id` and `slug`. It shows an override only when the override belongs to that stage. A run on a stage without a decision shows no routing receipt, like an unrouted run.
  - Failure cohorts take the task class and routed execution from the run's stage decision. An unclassified stage-scoped run is grouped by its own stage, not the session's first stage.
  - Improvement grants cite the routing rule of the stage an attempt ran under.
  - Canary reports take membership and arm from the session's canary-eligible stage decision and count only that stage's runs. A session whose only assignments are ineligible counts as outside the class. A stage-scoped session is overridden only when its override belongs to the canary stage. Membership still requires the admission to fall in the report window, and completeness still waits for the whole session to close.

The app and workers request the routed execution of the stage they act on. The worker loads it for the job's stage before it starts the attempt, and the enqueue, retry and review paths load it for the stage the queued run targets. When that stage has no routed execution, its own runtime applies, then the definition agent. Readiness checks skip a stage runtime only for stages that have their own routed execution.

### Stage-matched evidence

The database can also scope routing evidence to one stage. Only version 2 policies use it; every version 1 check and draft still uses the whole comparison.

- A benchmark task records the stage of the run it was captured from in `source_provenance`: `stageId`, and `stageSlug` as the stage was called then. A trial belongs to the stage with that id, so renaming a stage keeps its evidence, and a different stage that takes over the slug does not inherit it. A task captured before `stageId` was recorded finds the id through its run's attempt manifest, then the run.
- When no stage id is known, or the definition being checked has no stage with that id, the recorded slug decides. It must equal the stage slug exactly, with no case folding or trimming. A task with a null or missing `stageSlug` matches no stage.
- A policy still names a stage by slug. Before a check, the function that holds the definition states its stages with `internal.set_routing_evidence_stages(definition)`, a transaction-local setting, and clears it with null afterwards. `internal.factory_benchmark_task_revision_stage_slug` then returns the slug that definition gives the trial's stage. A new caller of the evidence checks must do the same, or renamed stages are matched by their recorded slug.
- `internal.factory_model_routing_evidence_reason` and `internal.check_factory_model_routing_target` take an optional stage slug. With a slug, the evidence requirements apply to the matching trials only. A stage with no matching trials returns `evidence_unavailable`. Without a slug, both return exactly what they did before.
- Draft qualification uses stage-matched evidence only for a draft whose `modelRouting.version` is `2`. A rule then counts only the trials of the stage its task class slug names, for quality, sample size, cost, latency, and recommendation. The receipt adds `evidenceStageSlug`, the stage's slug when the receipt was written, and keeps its version 1 or 2 cost format. Version 1 drafts and receipts are unchanged.
- Admission of a version 2 policy checks each rule's targets against the evidence of the stage being routed.

### Stage-scoped admission

A pinned policy with `modelRouting.version = 2` opts the session into stage scope. The contract accepts version 2. The compiler requires a version 2 policy to escalate unmatched stages and every task class slug to name a stage of the definition.

- A version 2 policy must set `onUnmatched` to escalate. The resolver reports any other kind as `invalid_policy`, and admission refuses it (`PT422`).
- The admission row records `routing_scope = 'stage'` and leaves its own routing decision, execution and canary columns null.
- After the admission row is inserted, admission resolves every selected stage by its pinned slug. A stage whose rule matches gets one decision row, at its position and with its slug. An unmatched stage gets no row and runs unrouted on the definition agent, because a definition with a routing policy can't give a stage its own runtime.
- In shadow mode every matched stage gets a shadow row, including an escalation, and nothing is routed.
- In active mode a stage whose decision is selected gets an active row with its execution. A stage that escalates runs unrouted on the definition agent. Its row keeps the escalation and its reason as an unapplied decision: shadow mode, with no execution. Run Inspector shows that reason for the stage's runs. Admission still refuses a selected target that is not among the activation's reviewed targets.
- Under a canary, only a stage whose slug and class match the canary is eligible. Admission refuses a session with two eligible stages. The eligible stage's row holds the arm, the bucket from the admission's activation number, and the baseline execution on the baseline arm. Every other stage whose decision is selected gets an ineligible baseline row, as an ineligible version 1 session does. If the baseline activation does not route that stage, it gets no row and runs unrouted: only the canary stage's baseline can refuse a session. An ineligible stage that escalates gets no row and runs unrouted. As in version 1, the candidate arm refuses an escalation.
- `create_session_command_with_routing_override` accepts an optional `stageId` in the override. A version 2 policy requires it, and a version 1 policy refuses it (`22023`). The stage must have a decision whose rule the override names. If that decision escalated, the override is refused with the escalation and its reason, as for a version 1 task. A canary baseline stage can still be overridden. The override applies to that stage only, and the first run is restamped only when the override is for the first stage. A replay matches the stage as well.
- `routing_decision_stage_id` on attempt manifests is still set by the existing trigger.

Stage ids are compared as uuids. A pinned stage id in another spelling that uuid input accepts, such as upper case or braces, still matches its stage.

### Stage-scoped lifecycle

The reviewed lifecycle accepts version 2 policies. Each target is checked against the evidence of its own stage: the stage whose slug equals the target's task class slug. Version 1 policies behave as before.

- `activate_reviewed_factory_routing` accepts version 2. It refuses an unmatched fallback (`PT422`). A target whose class has no slug, or more than one class entry, is `invalid_policy`.
- `activate_factory_routing_canary` accepts a version 2 class at any stage position. Its slug must match exactly one stage. Two matching stages are refused (`PT422`). Version 1 still requires the first stage.
- `rollback_factory_routing_activation` rechecks each version 2 target on its own stage's evidence. An unmatched fallback has no stage and is refused.
- `record_factory_improvement_routing` rechecks each version 2 target on its stage's evidence. An adoption must keep the policy version and each rule's class slug.
- `assert_factory_improvement_routing_targets` checks each changed version 2 target on its stage's evidence.
- `create_factory_workflow_child` refuses a child when the execution profile of any selected stage differs from the frozen profile, not only the current stage's. Graph registration already refuses a child target with a routing policy, so this is a second check.
- The benchmark frontier counts the cohort from the stage's own trials when a stage slug is given. Without a slug its output is unchanged.
- A routed execution needs a benchmark candidate key with at least one visible character.

## Choosing session or stage scope

In **Factory → Runtime & Releases**, **Routing decisions** sets the policy version:

- **One decision per session, from its first stage** (version 1). Admission matches the first selected stage's slug to a task class, and the decision applies to every stage of the session. Use it when one model should run the whole session.
- **One decision per stage, from each stage's slug** (version 2). Admission resolves every selected stage on its own: the Plan stage is routed by the rule for class `plan`, the Build stage by the rule for class `build`. Each task class picks one of the definition's stages; a class whose slug names no stage is an authoring error, and the message lists the available stage slugs. Unmatched stages always escalate, so the policy has no unmatched fallback.

Under version 2, a stage with no rule, or whose decision escalates, runs unrouted on the definition agent. A stage with a recorded decision that escalates keeps the decision and its reason, which Run Inspector shows for that stage's runs. A stage with no rule records no decision, and neither does a stage outside a canary whose candidate decision escalates, so Run Inspector shows no routing receipt for those. Because any stage can end up unrouted, creating a session under version 2 requires a current capability check for the definition agent, even when every selected stage has a rule. Benchmark evidence for a rule counts only the trials captured from the stage named by its class slug, and the evidence receipt names that stage.

To run Plan on model A and Build on model B:

- **Fixed choice:** give the Build stage its own runtime in the stage's **Runtime** setting, and leave the factory default for Plan. No benchmark evidence is required. A stage runtime can't be combined with a routing policy.
- **Evidence-backed choice:** choose one decision per stage, add classes `plan` and `build`, and give each a rule with the qualified configuration for that stage. Apply benchmark findings with the stage's slug as the task class slug, once per stage; the draft keeps each rule's receipt. Preview each stage against the saved draft, then publish in shadow mode and activate reviewed routing.

A canary under version 2 targets the rule of one stage. Its share and its comparison apply to that stage's runs only, and at most one stage of a session can be in the canary. Another stage that the candidate policy routes runs the previous activation's routing for that stage, or unrouted when the previous activation does not route it. A stage the candidate policy does not route, or whose candidate decision escalates, runs unrouted even when the previous activation routed it, so removing a rule in the candidate takes effect for every new session. A one-task override at session creation names the stage it applies to; other stages keep the policy's decision.

An application build from before version 2 cannot read a version 2 definition, or a definition of either version with a task class slug longer than 60 characters, including the revision that a session admitted under it is pinned to. Before rolling the app or workers back to such a build, restore a version 1 activation without such a slug so that new sessions stop pinning a revision the older build cannot read. Then let every session pinned to such a revision finish, or cancel it: the older build cannot load those sessions.

## Preview and inspect

- Edit routing rules in **Runtime & Releases** and save the draft. Preview a task class slug against that saved draft, or under version 2 one of its stages. A change to the draft or active definition requires a fresh preview.
- Preview and admission share the same resolver. Preview uses the manager’s authority and the draft’s writer repository. An admitted session uses its own authority and writer repository.
- Run Inspector reads the exact attempt’s routing receipt and original policy label. Factory managers can follow the retained benchmark evidence for the exact selected configuration.
- A decision's `shadow` mode means the policy's own choice was not applied. It does not mean the run was unrouted: a canary baseline can run the previous activation's routing, and a one-task override can replace it. For a shadow decision without an override, Run Inspector also reads `get_run_routed_configuration`, which uses the same lookup as the worker. When that returns a configuration, the run is shown as a canary baseline with the configuration it used.

## Benchmark-backed drafts

Workspace owners and admins can apply a comparison configuration to a task class. The draft save keeps the current factory activation and uses its normal stale-draft check. The routing rule retains the exact scorer revision from the experiment.

| Check                   | Draft requirement                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Frozen inputs           | The suite's latest revision holds the same task revisions and purpose as the compared one, and the scorer revision is current. The replay policy, capability check, connection and toolchain still qualify the exact configuration. A pending sandbox rotation or unavailable writer blocks the draft. |
| Quality and support     | The comparable cohort clears the declared pass-rate floor and minimum resolved trials. Known failures count in the denominator.                                                                                                                                                                        |
| Measured or priced cost | Every comparable trial has measured costs for the selected judge and measured or priced costs for execution. Estimated cost blocks the draft. The total must fit the mean ceiling when one is configured.                                                                                              |
| Wall latency            | A configured ceiling requires wall-time observations from every comparable trial. The 95th percentile is rounded up to whole milliseconds.                                                                                                                                                             |
| Confidence              | The comparison currently supplies no confidence value. Leave the confidence floor unset when applying a finding.                                                                                                                                                                                       |

The save transaction retains an immutable receipt with the draft and the exact experiment, candidate key, suite revision and purpose, scorer revision, and measured tradeoffs. Measured cost keeps the version 1 receipt with `measuredMeanCostUsd`. Priced cost writes a version 2 receipt with `meanCostUsd`, `costProvenance: "priced"`, and the pinned `priceRevisionIds`, so the rule's cost evidence names the exact price it used. The draft links to the frozen comparison configuration and suite revision.

A draft keeps **one receipt per rule** (`factory_routing_draft_evidence.rule_id`, from the receipt's `ruleId`). Applying a finding writes the receipt of the rule it drafts and replaces that rule's earlier receipt; the receipts of the other rules carry forward. So drafting `plan` and then `build` from comparisons leaves a draft with both receipts.

A later save, in the editor or from another finding, keeps a rule's receipt only when the rule's id, task class id, configuration and constraints are unchanged, its class still names the same stage, the configuration's experiment and the constraints still equal the receipt's, and the repository and pipeline are unchanged. Renaming a stage's slug and its class slug together keeps the receipt. Pointing the class at another stage drops it, also when that stage took over the old slug. A class whose slug names no stage in one of the two drafts, or whose earlier stage was removed, must keep its slug. The class display name and the rule's response to an unavailable primary (`onUnavailable`) can change; activation checks every fallback target on its own. Changing one rule drops only that rule's receipt. A save that keeps every receipt links to the draft holding them (`routing_evidence_source_draft_id`); otherwise the kept receipts are copied to the new draft (`carried_from_draft_id` names the draft whose request wrote each). The first save after a publication carries from the published draft. A receipt never returns once dropped, even if the rule is changed back.

Every reader uses the receipt of the rule in question: the activation dialog lists each rule's evidence, a canary can target the class of any rule with a receipt, and Run Inspector shows the receipt of the rule that routed the attempt's stage.

## Reviewed activation

- Use **Activate reviewed routing** on a saved draft with frozen benchmark evidence and a passing configuration test. Activation checks the expected head, requalifies every retained receipt (one per rule), and requalifies the exact targets against current factory authority. Rollback to a reviewed activation requalifies the same receipts.
- A new admission pins its reviewed activation, normal decision, and exact execution configuration. The workflow, repository, grants, approvals, tools, and budgets still come from the admitted factory definition.
- A workspace owner or admin can choose a reviewed target for one new pipeline session and supply a reason. The admission records the operator, reason, and resolved configuration alongside the policy recommendation. A retry of the creation request replays the recorded result.
- Worker claims and attempt receipts check the pinned runtime, harness, native model, agent prompt, and sandbox connection. Codex also uses the reasoning effort from the qualified benchmark configuration. Later activations affect future admissions. Retries and later stages reuse the session’s existing pin.

## Canary rollout

- Start a canary for a class whose rule has a retained benchmark receipt. Select the candidate share and use a compatible prior activation as the baseline. The rollout keeps the same workflow and authority across both arms.
- Each new admission records its assignment before queueing. The bucket is deterministic for the canary, task class, and session. Worker restarts and retries reuse that assignment.
- An authorized one-task override keeps the assigned cohort and pins the explicitly selected reviewed route before queueing. The selected route must pass the usual qualification and credential checks.
- Analytics compares the assigned cohorts using production attempts, including failed attempts and retries. The report shows missing measurements and explicit overrides. A comparison remains inconclusive when either arm lacks enough comparable evidence.

## Qualification drift and rollback

- A reviewed route is qualified against its exact model, harness, worker runtime, sandbox connection, toolchain, benchmark suite, and scorer revision. **Runtime & Releases** shows which candidate or reviewed canary baseline needs a new comparison. Activation rechecks the evidence against current qualification and authority.
- The worker evaluates supported canary metrics independently. Version 1 alerts on a pass-rate drop of at least 10 percentage points, or an increase of at least 25% in mean spend or attempt wall time per closed session. Each metric requires the canary's minimum support in both arms and comparable evidence with verified execution. Wallie retains the first breach for each metric with its sample counts, threshold, report, and the benchmark receipt of the canary class's rule.
- Open a degradation alert to review the retained evidence and the exact baseline activation. An operator can restore a compatible prior activation after a passing smoke test for the current head. Rollback appends an activation for new admissions and retains the original decisions, cohorts, and comparisons.
- **Runtime & Releases** requires a different revision for rollback. This guard also applies when multiple legacy activations share a revision.

## Rollout criteria

| Exposure        | Evidence to review                                                                                                                                                                                                                                                                                                                                                                     | Operator action                                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shadow          | Verify the saved policy's task match, decision reason, and exact configuration for representative admissions. Check the policy digest and rule in Run Inspector.                                                                                                                                                                                                                       | Publish the draft in shadow mode. Production keeps its admitted execution profile while Wallie records the recommendation.                                                                                       |
| Canary          | Start from the frozen comparison's exact candidate, suite, scorer, and replay policy. Require the configured quality floor and resolved-trial count, measured or priced cost for every comparable trial, and complete wall observations when a latency ceiling applies. Verify current qualification, authority, and a passing smoke receipt tied to the saved draft and current head. | Activate reviewed routing for the eligible task class: the first stage's class under version 1, or the class of exactly one stage under version 2. Choose a compatible prior activation and the candidate share. |
| Full enrollment | Review the exact canary's measured outcomes with the required support in both arms. Require comparable scoring, complete spend and latency coverage, verified execution attribution, and no unresolved quality or budget regression. Requalify material changes before the decision.                                                                                                   | Save and smoke-test a draft against the current head, then explicitly activate reviewed routing for all new eligible sessions.                                                                                   |

Keep the existing exposure while measurements are missing, incomparable, or below the support floor. A lower measured price cannot compensate for a failed quality floor. Investigate a retained degradation alert before widening exposure. To roll back, use the alert's exact prior activation and current smoke test, then verify that new admissions use the restored profile while the running attempts keep their original routing receipts.
