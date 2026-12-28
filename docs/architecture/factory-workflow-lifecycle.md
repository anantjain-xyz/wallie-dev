# Workflow lifecycle

Factory managers can pause, resume, or cancel an enrolled workflow. Each command names the root, the displayed generation, and a unique request ID. Wallie rotates ownership and commits descendant retirements in the same transaction as the new state.

```mermaid
stateDiagram-v2
  Running --> Paused: Pause
  Paused --> Running: Resume
  Running --> Canceled: Cancel
  Paused --> Canceled: Cancel
```

| State    | Descendant work                                                                     |
| -------- | ----------------------------------------------------------------------------------- |
| Running  | The root can admit and claim work under the current grants and budget.              |
| Paused   | Queued work stays parked. Running attempts retire with their exact job and run IDs. |
| Canceled | Queued and running work retire. Accepted checkpoints and receipts stay available.   |

Resume rechecks the pinned policies, grants, source, and stage. It queues the original job for one fresh attempt, preserving any feedback, Git input, and retry origin bound to that job. The attempt that the pause interrupted does not use up a retry or lengthen the next retry delay. A still-parked job that never had a claim can keep its first attempt. An old worker cannot adopt new output or restart a retired attempt. An exact replay returns the recorded command receipt.

Pause leaves a retired stage in progress so that resume can restart it. Three cases do not restart:

- Resume skips a child that can no longer run, for example because its own execution budget is exhausted. The child stage moves to rejected, and its branch settles as canceled.
- Canceling a paused workflow also rejects the stages that the pause retired.
- Pause rejects and archives a running repository validation session. Resume admits a new session for the same repository base.

Pause and cancel leave an open review open, because no job is active then. A member of a stopped workflow cannot get a new job, so a decision that queues one (requesting changes, or approving a stage that has a next stage) is refused and saves nothing. The refusal is `PT409` with the detail `workflow_paused` or `workflow_canceled`, and `POST /api/sessions/:sessionId/phase-action` returns that detail as `reason`. After a resume the same decision goes through.

An interrupted foreman keeps its original issue and measured usage. After resume rotates ownership, the current owner can resolve an undecided occurrence through the scoped route command.

## Cleanup

- Workflow retirement records the exact sandbox obligation before returning. Node and Workerd maintenance lease and retry each pending stop.
- A provider-confirmed stop or an exact already-gone response settles a known handle. The receipt names the workspace, provider, connection revision, and handle. Recovery also attaches each positive receipt to its exact acquisition before proceeding to the next handle.
- The saved provisioning reservation binds the exact run before provider creation. A late callback records the handle against the retired run. When a worker dies before its callback, maintenance uses the same reservation to find the sandbox and reconcile its stop receipt.
- If cancellation wins before registration, the worker releases its empty reservation. The ledger records unregistered acquisitions separately from provider stops and still accepts an exact late handle from work started before registration was deployed.
- An unresolved provider request keeps its credentials and obligation through the acquisition and lifetime window. An empty exact lookup after that window records expiry. A stop confirmation requires provider evidence.

## Operator commands

- Read `GET /api/sessions/:sessionId/workflow-lifecycle` for the current state and generation of a visible root.
- Send `POST` to the same route with `action`, `expectedGeneration`, and `requestId`. Use the same request ID for a retry of identical intent.
