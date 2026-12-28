import type { PipelineStage } from "@/features/sessions/types";

/**
 * Why workspace owners and admins approve a stage, as the end of a sentence.
 * Null when the stage has its own approvers or anyone can approve it.
 */
export function ownerApprovalReason(
  stage: Pick<PipelineStage, "anyoneCanApprove" | "approverMemberIds" | "approversLeft">,
): string | null {
  if (stage.anyoneCanApprove || stage.approverMemberIds.length > 0) return null;
  return stage.approversLeft
    ? "because everyone chosen for this stage left the workspace"
    : "because no approver is chosen for this stage";
}
