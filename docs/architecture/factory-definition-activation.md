# Factory definition activation

Each factory's active revision is the target of its highest activation number. Publication and rollback append to that history. [Session admission](factory-session-inputs.md) pins the active revision under the same workspace lock fence.

## Commands

`/api/workspaces/[workspaceId]/factory-definition` exposes the workspace’s default factory. The authenticated browser also has an explicit scope at `/api/workspaces/[workspaceId]/factories/[factoryId]/definition`. These are separate from the versioned Factory API's machine session authority.

| Method and action      | Behavior                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET`                  | Active workspace members can read the observed head and recent activations. Use `beforeActivationNumber` to page backwards. |
| `POST` with `draft`    | Managers save a compiled structured or JSON source against `expectedActivationNumber`.                                      |
| `POST` with `publish`  | Managers publish a saved `draftId` against the same expected activation it was saved from.                                  |
| `POST` with `rollback` | Managers activate a previously active `revisionId` against the expected current activation.                                 |

Use `expectedActivationNumber: 0` when no definition is active. A stale activation or draft base returns `409`. Activation also returns `409` if a concurrent GitHub update holds the installation or repository lock. Invalid references, incompatible configuration, and unavailable authority or capability evidence return `422`. The caller can inspect compiler diagnostics by field path.

## Policies page and the shared settings draft

Runtime & Releases is the stage authoring surface and the only place a draft is published. Its draft saves also carry pipeline names and archived-stage history without changing the live pipeline.

**Factory → Environment → Policies** (`/w/<slug>/policies?factory=<id>`, workspace owners and admins) edits one factory's execution policy and delivery policy as sections of that factory's draft, through `/api/workspaces/[workspaceId]/factories/[factoryId]/definition/settings`. `GET` reads the factory through the viewer's RLS session: a factory the viewer cannot access, an archived factory or one in another workspace returns `404`, and only owners and admins receive the unsaved draft. `POST` saves with the same workspace-manager check. The page shows the live release number and whether a saved draft is waiting, labels those blocks "Saved to draft — publish in Runtime & Releases to apply", and links to the draft review. The review-ready hold and run retention on the same page are labelled "Applies immediately": the hold is a live per-pipeline setting and retention a live per-factory setting, neither part of the draft. Every section reports unsaved edits to one page-level leave guard (reload, links, sidebar, factory switch, browser Back/Forward). A factory with no definition shows set-up guidance instead of the draft forms; run retention still shows.

Workspace → Integrations still uses `/api/workspaces/[workspaceId]/factory-definition/settings`, which resolves the workspace default factory, for the Default factory status and its coding agent and execution policy controls, and, only while that factory has no definition, its workspace-wide delivery policy (with a definition, delivery policy is edited on Factory → Policies). Those sections say they apply only to the default factory and link to its Policies page. The Integrations bookmark links owners and admins to that factory and shows published or live stages to members. Choose the definition’s sandbox provider in Runtime & Releases → Runtime and advanced settings. The separate workspace provider and its connections are in Workspace → Integrations.

- Each section saves against the activation number and draft ID that supplied its values. A stale save returns `409`. **Reload configuration** refreshes those identities and retains unsaved fields.
- **Review and test saved draft** (Workspace → Integrations) and **Review & publish draft** (Policies) open Runtime & Releases for the draft and activation displayed. Review the staged policy requirements and run a configuration test there before publishing. A stale handoff requires a reload rather than switching to a newer draft. Staged policy revisions join the published configuration in the activation transaction.
- Credentials and connection tests use the operational integration records. Linear stage routing is per factory: each factory's rework and landing stages are validated against that factory's active revision and record its published stage IDs. Changes apply immediately. See [Pipeline and worker lifecycle](pipeline-worker-lifecycle.md#linear-stage-routing).

## Definition editor

Open **Factory → Runtime & Releases** as a workspace owner or admin and select a factory. For a new non-default factory, choose an unused, connected repository and create a serial pipeline. Assignment moves the repository out of the default factory's inventory and keeps its ID, so a skill imported from it still names its source; it never moves a repository already used by the default factory or another factory. Creating a pipeline reserves an empty anchor in the selected factory. It does not copy default stages, grants, or credentials.

**Pipeline** edits the ordered serial stages; **Workflows** are separate. Structured fields and JSON source edit the same definition. **Validate and preview** runs the shared compiler and compares the result with the published revision. Switching from JSON to structured mode also runs the compiler, except when returning from the unchanged empty setup source. Add a stage before validating or saving it.

- If the setup response can't be confirmed, the editor reads the current factory state before allowing another setup attempt. If it can't read that state, use **Reload definition**. Definition rollback does not undo a committed repository assignment or remove a pipeline created in setup. Setup doesn't provide a way to move the repository back, and disconnecting and reconnecting GitHub doesn't either: the repository returns to the factory it was assigned to.
- Saving writes a shared draft against the activation and draft version shown when editing began. On a conflict, reload to inspect the latest version and choose whether to apply the retained edits or discard them.
- Browser publication uses the latest-draft compare-and-swap. It publishes the tested version for new sessions without rewriting the pipeline rows used by legacy sessions.
- Revision history retains the exact definition for each published revision. A revision permalink or source draft link opens that immutable record. Selecting a revision compares it with the current one.
- Each stage has a **Runtime** choice. **Use factory default** runs the stage on the agent provider and model from Runtime and shows which one that is. **Choose a runtime for this stage** shows the same agent provider, model, and reasoning effort controls as Runtime. Reasoning effort appears only for a provider that supports it. A new stage runtime starts as a copy of the factory default, and the compiler drops it until something differs. Switching back to the default removes the stage's `agent` key. JSON source shows and keeps the same `agent` object.
- The stage runtime control explains the compiler's rules before validation. With a model routing policy, a stage can't have its own runtime. With a service credential, an execution grant, or tool bindings, a stage must keep the factory's agent provider but can use another model. The compiler still decides; its diagnostics for a stage runtime appear under the matching control and in the validation list.
- Use the sandbox capability check on the saved draft or selected revision when activation requires a fresh receipt. Publishing a draft or rolling back to an earlier revision affects new sessions. Existing sessions retain their admission revision.
- When stages use more than one runtime, the check shows one row per distinct agent provider and model, with the stages that use it. Each row has its own status and **Run sandbox check** action, and a summary such as "1 of 2 runtimes checked" shows what publishing still needs. Without stage runtimes the check is a single row, as before. The execution profile lists each stage runtime's credential and capability readiness under **Stage runtimes**.
- Review changes and the revision comparison show a stage's agent provider, model, and effort. A stage without its own runtime reads as "Factory default".

A current sandbox check and a current passing [candidate smoke test](factory-candidate-smoke.md) are required before publishing a draft or rolling back to a revision. **Test** holds the saved draft's execution profile and sandbox check. **Publish** runs the draft's configuration test and says what still blocks publication, with a link to the fix.

## Effective credentials

There is no credential cascade. A release is either **member-run** or **service-run**, and the readout says which:

| Mode                               | Runs as                                     | Status shown                                                                                                                                                                          | Fix it in                                    |
| ---------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Member-run (no `executionGrant`)   | "Each person's own &lt;Provider&gt; access" | The viewer's own access: **Connected**, **Not connected**, or **Reconnect needed**. A missing credential refuses session creation.                                                    | Personal → Provider access for that provider |
| Service-run (`executionGrant` set) | "Service credential"                        | Binding readiness: **Ready** or **Missing**. A missing binding fails the session; personal access is never used instead. Automation and machine-started sessions must be service-run. | Runtime & Releases → Service credentials     |

The sandbox is always the workspace's connection for the provider the release names. Its status is **Check passed**, **Not connected**, **Disabled**, **Not checked**, **Check out of date** (the connection or runtime changed since the last check), **Check running**, or **Check failed**. Each links to Integrations → Sandbox connections or to the sandbox check for that release.

- **Factory Overview** shows the readout for the live release in the **Sandbox** and **Runs as** rows. It reads `GET /api/workspaces/[workspaceId]/factories/[factoryId]/effective-credentials`, which any member who can see the factory may call. The factory and release are read through RLS. The response describes only the viewer's own provider access and the service binding's readiness, never another member's. Sandbox status and the IDs its links need are returned only to workspace owners and admins.
- **Runtime & Releases** shows the same chips and links in **Execution profile for this draft/revision**, for each stage runtime too. It reads the manager-only `execution-profile` route, whose readiness entries carry a `code` (for example `credential_not_connected`, `binding_missing`, `sandbox_not_connected`, `check_stale`) next to the reason.

Both reuse `checkFactoryDefinitionReadiness` (`src/lib/factory-definitions/execution-profile-readiness.ts`). Readiness checks read metadata only and never load key material. A member-run profile is always checked against the viewer.

## Checking a saved runtime

Managers can run a capability check at `/api/workspaces/[workspaceId]/factory-definition/capability-check`. Submit `{"target":{"kind":"draft","id":"<draft UUID>"}}` or use `"revision"` and its UUID. The API returns `202` and runs the probe against the saved definition’s repository, agent, model, and sandbox provider. Poll the same endpoint with `draftId` or `revisionId`.

A definition whose stages use another agent provider or model needs one check per runtime. Add `"runtime":{"provider":"<agent provider>","model":"<model>"}` to the request, and `agentProvider` and `agentModel` to the poll, to check one of them. Without them the API checks the definition agent. A runtime the saved definition doesn't declare returns `422`. Activation needs a current receipt for every runtime.

The probe uses the current sandbox connection and current manager credential. Its receipt belongs to the saved definition digest. Onboarding and sessions without a pinned definition continue to read workspace runtime checks.

For each runtime a definition declares, one receipt decides: the latest one for the saved digest or, without one, the latest workspace receipt. Either must be for the same repository, sandbox connection revision, agent provider, and model. A receipt for anything else is ignored: it doesn’t prove the runtime, and it doesn’t hide an earlier receipt that does. So an edited draft can use a workspace check of its runtime, even after the workspace checked another one. Activation (`internal.assert_factory_authority`), session execution, this endpoint, and the sandbox connection page all follow this rule (`src/lib/sandbox-capabilities/definition-check.ts`).

Workspace → Integrations → Verify setup links to that exact draft or revision and its writer repository in Factory. It doesn’t start the probe or a configuration test. A receipt for a replaced connection is stale. Without a saved definition, Verify setup still offers the separate workspace probe.

## Authority and transaction ordering

Publication and rollback recompile stored bytes against the current workspace catalog and require the same canonical definition and digest. The service obtains enabled sandbox providers and probe requirements from the deployed provider contracts.

The database serializes writes through the workspace and factory locks and rechecks live rows before appending. The actor must still be an active owner or administrator with a current personal credential for the selected agent. The selected repository and its GitHub installation, policy revisions, approvers, sandbox connection, and latest matching capability report must remain eligible. Authority and credentials stay with their operational records. The revision keeps the compiled configuration and author identity.

Publishing copies the immutable draft bytes into a revision and appends its activation in the same transaction. Rollback appends an activation for an earlier revision. A failed command leaves drafts, revisions, history, and existing session pins intact. See [Factory definition records](factory-definition-records.md) for the storage contract.
