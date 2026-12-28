# Publish a benchmarked factory improvement

A factory manager binds a connected GitHub repository and a dedicated definition base branch. The base must already contain the active canonical definition at `.wallie/factory-definitions/{factoryId}.json`. The publisher checks the exact file digest before freezing the remote commit and tree.

| Operation                                                                | Factory API                                                                                                                      |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Configure the repository and branch with `repositoryId` and `baseBranch` | `POST /api/workspaces/{workspaceId}/factories/{factoryId}/improvement-publication-target`                                        |
| Publish or retry the exact qualified revision with an empty body         | `POST /api/workspaces/{workspaceId}/factories/{factoryId}/improvement-proposals/{proposalId}/revisions/{revisionId}/publication` |
| Read the recorded publication                                            | `GET` on the same revision-specific route                                                                                        |

- Publication binds the latest qualified proposal, its active base, both frozen comparisons, and the configured repository. The PR body records those identities and the rollout expectation.
- A leased publisher pins one commit whose parent is the frozen base and whose tree replaces only the definition file. The publisher creates its revision-specific head with create-only semantics.
- The publisher opens a draft and attaches it only after verifying the repository, commits, and exact candidate file. Confirm the attached head SHA before marking the draft ready for human review. [GitHub draft review controls](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/changing-the-stage-of-a-pull-request)
- If GitHub's create response is uncertain, retry the same revision. The publisher searches all PR states in the original authorized repository. A pending response preserves the outstanding request.
- GitHub review and merge are separate from activation. Wallie records the published identity for a later explicit adoption decision.
- The identity never changes: repository, number, URL, commits. The recorded state (draft, open, closed or merged) follows GitHub's pull request webhooks. An older event changes nothing, and a merge is final. If no webhook has reached a record yet, the first read of the publication asks GitHub and saves the answer. The state only guides the reader. Adoption still verifies the merge and approval with GitHub.

The [improvement loop qualification](../development/factory-improvement-loop-qualification.md) publishes a real draft in the existing `anantjain-xyz/wallie-dev` repository against a unique test base.
