import { workspaceActionError } from "@/features/settings/workspace-action-error";

export const pipelineSaveRetry = "Couldn’t save the pipeline. Your edits are still here.";
export const pipelineSaveUnconfirmed =
  "Couldn’t confirm the pipeline was saved. Your edits are still here.";

export function pipelineSaveError(status: number, body: unknown) {
  if (
    status === 409 &&
    body &&
    typeof body === "object" &&
    "archivedStageSlugs" in body &&
    Array.isArray(body.archivedStageSlugs)
  ) {
    const slugs = body.archivedStageSlugs.filter(
      (slug): slug is string => typeof slug === "string" && /^[a-z0-9][a-z0-9-]*$/.test(slug),
    );
    if (slugs.length === 1)
      return `An archived stage already uses the slug “${slugs[0]}”. Rename the new stage, then save again.`;
    if (slugs.length > 1)
      return `Archived stages already use these slugs: ${slugs.join(", ")}. Rename the new stages, then save again.`;
  }
  if (status === 400 && body && typeof body === "object" && "invalidApproverMemberIds" in body) {
    return "Choose active workspace members as approvers, then save again.";
  }
  return (
    workspaceActionError(status, body) ??
    (status >= 500 ? pipelineSaveUnconfirmed : pipelineSaveRetry)
  );
}
