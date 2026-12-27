export const id = "11111111-1111-4111-8111-111111111111";
export const workspaceId = "22222222-2222-4222-8222-222222222222";
/** What `claim_github_pr_refresh` returns for one pull request. */
export const claim = {
  session_id: id,
  workspace_id: workspaceId,
  claim_token: "33333333-3333-4333-8333-333333333333",
  policy_revision_id: id,
  requirements: {
    version: 1,
    deliveryMode: "code",
    requiredChecks: [],
    minimumApprovals: 0,
    requireCodeOwnerReview: false,
    requireResolvedThreads: true,
    requiredEvidence: [],
    freshnessSeconds: 3600,
    requireArtifactApprovalForDelivery: true,
  },
  artifact_review_revision: 1,
  checkpoint_run_id: id,
  repository_id: id,
  repository_full_name: "anantjain-xyz/wallie-dev",
  github_repository_id: 1196742316,
  installation_id: 123,
  installation_suspended: false,
  repository_archived: false,
  pr_epoch_id: id,
  pr_number: 592,
  branch_name: "wallie/sessions/session/epoch",
  base_branch: "main",
};
