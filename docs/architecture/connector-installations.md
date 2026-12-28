# Connector installations

An installation binds a verified provider tenant and installation ID to a Wallie
workspace. Each resource has one factory owner. An authorized workspace owner
or admin publishes a mapping revision to enable or disable the resource.
Disabling a resource suspends its GitHub request rules and Linear write
settings. Enabling it again resumes them as they were saved.

| Provider | Resource identity     | Credential authority                                                                                                  |
| -------- | --------------------- | --------------------------------------------------------------------------------------------------------------------- |
| GitHub   | Numeric repository ID | Existing GitHub App installation owned by the workspace. The repository must belong to that installation and factory. |
| Linear   | Team or project ID    | The workspace's `LINEAR_API_KEY` at the secret ID and material revision used to verify the Linear organization.       |
| Slack    | Channel ID            | The verified workspace and app install with an encrypted bot token pinned to the current generation.                  |

A connector installation belongs to one workspace. A GitHub App installation
can be linked to several workspaces, and each linked workspace can configure
the GitHub connector for it. Linking proves GitHub account ownership or
organization admin, so setup needs only the workspace's own unsuspended
`github_installations` row. Each workspace gets its own connector row with its
own generation, credential reference and disconnect state, so disconnecting in
one workspace leaves the others connected.

Several workspaces can also configure one Linear organization. Each pins its
own `LINEAR_API_KEY`, so discovery, outbound updates and authority checks use
that workspace's key, and rotating or revoking one key affects only that
workspace. Linear has no OAuth link, so the setup route queries
`viewer { admin }` with the workspace's own key and passes the result to
`configure_connector_installation` as `p_linear_admin_verified`. When another
workspace already holds the organization, the function refuses the call
(`PT403`) unless the key belongs to a Linear admin, and the page asks for an
admin's key. The first workspace to connect an organization needs no admin
key. A transaction advisory lock serializes claims of one organization, so
two concurrent first claims cannot both skip the check.

Several workspaces can also install the Slack app into one Slack team. Each
runs its own OAuth install and stores its own encrypted bot token. When
another workspace already holds the team and app, the callback reads the
installing Slack user with `users.info` and passes `p_slack_admin_verified` to
`configure_slack_connector_installation`. Without a Slack workspace admin or
owner, the install is refused (`PT403`), and Connectors explains that an admin
or owner must install it. The first workspace's install needs no proof.
`users.info` needs the `users:read` bot scope. Wallie requests it on every
install but does not list it as missing. Existing installs only need to
reauthorize to link the team to a second Wallie workspace. Slack's
`app_uninstalled` event disconnects every workspace's row for the team and
app. `tokens_revoked` disconnects the rows whose bot user's token was revoked.
Mappings and history are kept. Slack retries events with their original
`event_time`, so a revocation skips any row whose token was stored at or after
that time: a retried or late uninstall cannot disconnect a later reconnect.
The check runs again after the installation row is locked, so it also covers a
reconnect that commits while the event waits.

A resource (a repository, Linear team or project, or Slack channel) maps to at
most one factory across all workspaces, even when several workspaces share the
installation. Ingest resolves the mapped resource first and then that
resource's installation, so a provider event reaches one factory. To hand a
resource to another factory or workspace, a workspace owner or admin of the
owning workspace disables its mapping (or disconnects the connector) and then
chooses **Release resource**. `release_connector_resource` checks the expected
installation generation and mapping revision and sets `released_at`. The
released row keeps its mapping revisions, deliveries, receipts and
conversation sources, which only the original factory's members can read. A
new claim creates a new row. A released row has no subscription, so late
events for it are ignored, even after its connector reconnects.

Provider setup verifies the tenant, installation, and selected resources before
calling the service-only configuration functions. Factory members can read
mapping history in their own factory. The installation state lookup returns
`connected`, `credential_unavailable`, or `disconnected` and omits credential
material.

The last name Linear or Slack returned for a mapped resource is kept in
`internal.connector_resource_names`. `record_connector_resource_name` saves it
when an owner or admin maps the resource or opens its mapping, so a rename
shows after the next such visit. The manager inventory returns it as the label,
because factory managers cannot look up names at the provider. It is for
display only. It is not in the member-readable mapping table because it can
name a private Slack channel. A GitHub repository's label comes from its synced
`github_repositories` row. A mapping saved before names were kept has none
until an owner or admin opens it.

## Factory connectors

Open **Factory → Connectors** (`/w/<slug>/connectors?factory=<id>`) for the
factory, then choose a provider. The page follows the shell's factory scope.
Factory managers see the mappings; other members see who manages them and a
link to their own Slack account. Every member also sees the factory's
**Linear stage routing** (`#linear-stage-routing`): where Linear Rework restarts
and which stage lands merged work. Only factory managers can save it; see
[Linear stage routing](pipeline-worker-lifecycle.md#linear-stage-routing).
Changes apply immediately; they are not part of a factory release. Unsaved
stage routing edits are guarded on reload, links, sidebar navigation, the
factory switch and browser Back/Forward. Workspace owners and admins can verify the existing
GitHub App or Linear key or install Slack. Select a resource returned by the provider to map it to the factory.
A GitHub repository exposes separate intake labels for issues and pull requests.
On a Linear mapping, **Linear routing and outcomes** lets admins choose which
workflow state IDs trigger intake and whether to post progress or change an
issue's status after final approval.

Factory managers can inspect the selected resource's ingress and outbound
history. The panel shows retained delivery state, a bounded reason, and retry
timing. Linear discovery shows the next scan, a current provider cooldown, or a
sanitized failure that still belongs to the current scan configuration. It
shows discovery as disabled after a factory release until the issue rules are
saved again.
**Schedule retry** advances one eligible receipt within its original
retry window. **Schedule status check** schedules an observation for a delivery
whose result remains unknown. Both actions preserve existing attempts, and the
worker rechecks credential and mapping authority before processing the receipt.

## Slack installation

1. Create an internal Slack app. Add the Wallie HTTPS `/api/slack/callback`
   URL as an OAuth redirect. Set `SLACK_APP_ID`, `SLACK_CLIENT_ID`,
   `SLACK_CLIENT_SECRET`, and `SLACK_SIGNING_SECRET` on the Wallie server.
2. Add bot scopes `app_mentions:read`, `chat:write`, `channels:read`,
   `channels:history`, `groups:read`, `groups:history`, and `users:read`
   (`users:read` is needed only to link a Slack team to a second Wallie
   workspace). Use a workspace
   installation with token rotation disabled for this connector. Add `openid`
   under **User Token Scopes** for the separate account-linking flow.
3. In **Factory → Connectors → Slack**, enter the exact workspace ID from the
   `T…` segment of its Slack client URL and approve installation. Wallie
   compares the returned team and app IDs and shows the actual grants.
4. Invite the bot to a channel in Slack. Select the channel in Wallie and
   map it to the factory. Wallie verifies bot membership and rejects shared,
   archived, and direct-message conversations.
5. Each participant opens **Settings → Slack account** while signed
   in to Wallie and chooses **Link my Slack account**. Wallie binds the signed
   Slack user and team IDs to the current Wallie member. The list shows each
   Slack workspace mapped to one of the participant's factories once. Starting a
   link needs one of those factories. An existing link belongs to the member and
   the Wallie workspace, so the participant can always see and unlink it there,
   also with no factory or after the Slack workspace is disconnected
   (`list_own_slack_links` and `revoke_own_slack_link`, which take the member
   from the session).
   Linking a Slack account that another member holds, or a second account, returns
   `slackResult=already_linked` and asks for the existing link to be removed first.

**Disconnect** removes Wallie's bot credential and advances the installation
generation. It preserves mappings, actor history, and source references.
Slack workspace administrators manage the app's installation in Slack.

[Slack OAuth installation](https://docs.slack.dev/authentication/installing-with-oauth/) ·
[Sign in with Slack](https://docs.slack.dev/authentication/sign-in-with-slack/)

## Rotation and disconnect

- Rotation increments the installation generation and replaces the credential
  reference. The resource IDs, mapping revisions, and existing conversation
  sources keep their identities.
- A change to the existing Linear key invalidates connector authority until
  provider setup verifies and records its new material revision. A suspended
  GitHub installation or unavailable repository also blocks live access.
- `read_workspace_linear_connector_status` reports that state next to the saved
  key. **Workspace → Integrations** (the Linear section and Verify setup) and
  onboarding (the Linear step and its setup check) then ask to reconnect Linear
  in **Factory → Connectors** instead of showing Linear as connected. The
  onboarding check does not block finishing setup, because sessions can start
  without a connector. A connector that was disconnected on purpose is not
  reported.
- Disconnect clears live connector credential references. Existing conversation
  sources keep their session access rules. GitHub and Linear credentials used
  by existing integrations have their own lifecycle.
- Reconnect through verified setup for the same workspace and provider tenant.
  Use the current generation. If the provider issued a replacement installation
  ID, the current installation must be disconnected or unavailable. Enabled
  mappings can resume their saved cursors. Disabled mappings require a new
  enabled revision.
- Connector database operations resolve live subscriptions with
  `read_connector_subscription` before use. Cursor writes require the exact
  installation generation, mapping revision, and cursor generation from that
  read. A stale worker must reload before advancing a cursor.

## External actors

Provider adapters verify the installation, tenant, and immutable upstream
actor ID before requesting a link. A human links their own Wallie account.
A workspace owner or admin can link a service actor to an existing factory
service principal. Revocation retires the link and preserves its history.

| Decision    | Required authority                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| Start work  | A current resource mapping, a verified actor link, and an exact execution grant with permission to create sessions. |
| Review work | A verified human link and current factory access. The review command applies its own artifact and reviewer checks.  |

The event resolver records the initiator separately from the service principal
and budget payer. A service actor must match the principal on the grant.
Intake and review commands recheck the actor link in the same transaction as
the admission or decision so revocation can take effect before the write.

## GitHub requests

A GitHub request starts when a verified human applies a configured label to an
open issue or pull request. The factory owner or admin saves the label ID for
each item type on the mapped repository. The rule pins the current service
execution grant and active factory definition. Update the rule after changing
either. Until then every request is denied, and the connector page shows the
rule as off so the same label can be saved again.
Requests denied in the meantime need the label applied again. Activating the
definition the rule was saved with, for example by a rollback, restores it
unless a manager stopped the rule first. The page offers Stop for every saved
rule, also when provider access is unavailable. The inventory reports stopped
and out-of-date rules the same way, as off.

A rule is also off while the repository's mapping is disabled. Enabling the
mapping turns it on again, unless a manager stopped it. Items labelled before
that do not start work.

The webhook records newer open, close, and label removal events for each source.
It captures the exact base branch and same-repository head SHA for pull
requests. The session prompt includes bounded GitHub title and body as external
context. One transaction rechecks the actor and grant, creates the session and
first job, and binds the issue or pull request to the conversation.

The same pull request deliveries still wake verification refresh. Existing
automation rules consume their existing event types independently. A pull
request with an existing Wallie source or an active automation intake keeps
that attribution when it receives the request label.

A label on a pull request Wallie opened is denied. A person's own pull request
can start work, also from a branch that starts with `wallie/`; see
[how Wallie tells them apart](factory-github-automation-events.md).

### GitHub conversation continuity

The `issue_comment` webhook attaches comments from a verified human to the
existing issue or pull request conversation. Wallie matches the repository and
thread against its admission receipt. GitHub uses a separate numeric issue ID
for the pull request timeline. The first qualified comment records that
association. Edits preserve the original conversation entry and append the
new version. Deletions record a tombstone and leave the conversation history
available. Replays share the provider's comment identity. App and bot actors
are ignored at the webhook boundary. A retryable database lock defers the
exact signed delivery to the worker, which applies the same deduplication.
Review decisions use the signed-in Review Workbench and its exact review target.

Linked progress and outcomes use durable outbox receipts. Review-ready
notices link to the exact stage and artifact version. Wallie resolves the
current review revision for that artifact just before sending. Each notice
has its own immutable identity. A retry observes the original
GitHub thread before settling a write with an unknown result. The observation
needs the exact delivery marker and the App's verified bot identity.

The App needs **Issues** read access to receive issue comments. Replies on an
issue require **Issues** write access. Replies on a pull request use **Pull
requests** write access. Check the approved installation permissions and the
`Issue comment` webhook subscription when enabling this flow.
[GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app)

## Slack thread intake

Enable Slack bot events `app_mention`, `message.channels`, and `message.groups`
with the HTTPS Request URL `/api/slack/events`. Also subscribe to
`app_uninstalled` and `tokens_revoked`, so revoking the app disconnects every
Wallie workspace that installed it. Slack signs the raw request
before Wallie accepts it. The app must already belong to a mapped channel.
A factory needs a published definition with an active session-creation grant.
Each person who sends a request or follow-up links their Slack identity in
Wallie.

Start a linked session by mentioning the installed bot at the root of a
thread. Follow-ups continue the existing conversation. Wallie checks the
current channel and actor before using the signed event. Duplicates do not
create another session. Edits append a new version and deletion retains a
record that fences later delivery. A follow-up from a linked actor can wait
briefly for its exact root when Slack delivers events out of order.

[Slack HTTP events](https://docs.slack.dev/apis/events-api/using-http-request-urls/)

## Slack review and clarification actions

Enable Interactivity and set its HTTPS Request URL to
`/api/slack/interactions`. Each card points to an exact session, artifact,
version, and review revision. Wallie checks the signed Slack actor against
the active linked Wallie account and applies the same review and
clarification commands used by the Workbench.

A Slack button is valid only on its registered message in the linked thread.
Clarification answers also require the same person and the registered Slack
modal. A revoked actor or an older review cannot change the current decision.
When Wallie refuses an approval at once, only the person who pressed the button
sees a message that it was not recorded, and the card stays as it was. An answer
that cannot be taken shows its error in the modal.
Open the exact Workbench link to see the current result.

[Slack interactivity](https://docs.slack.dev/interactivity/handling-user-interaction/)

## Slack delivery and recovery

Wallie posts acceptance, review, clarification, and final notices to the
original Slack thread. Factory → Connectors shows redacted intake and delivery
receipts. Changes to the review discussion refresh the existing card at the
same Slack timestamp with an action for the current revision. Wallie checks a
pending write before editing that card again. Once the artifact advances,
Wallie closes the last confirmed card. A stale card cannot change a later
review.

Archiving a session pauses unsent review cards. After restoration, the same
notice resumes when due if the worker can claim it with more than ten seconds
remaining before its original deadline. Wallie keeps any existing card and
continues checking writes that may have reached Slack. Review actions need an
active session.

Slack send and edit work uses the shared outbox. Each attempt rechecks the
current lease, installation generation, channel, bot, and linked thread.
A review card whose earlier attempts made no write gets a new action target
when Slack was reconnected or the channel mapping changed in between, so its
buttons match the current installation.
When a write result is unknown, the worker looks for the original marker and
bot identity on the exact thread. A lookup that finds no marker leaves the
receipt open for observation. This allows for a reply that Slack accepted and
someone later removed. A deleted thread or lost channel access appears as a
blocked delivery without undoing Wallie work.

[Slack thread reads](https://docs.slack.dev/reference/methods/conversations.replies/)
