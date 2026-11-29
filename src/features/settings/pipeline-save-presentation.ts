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
      return `Restore the archived stage with this slug or choose a different slug: ${slugs[0]}`;
    if (slugs.length > 1)
      return `Restore these archived stages or choose different slugs: ${slugs.join(", ")}`;
  }
  if (status === 400 && body && typeof body === "object" && "invalidApproverMemberIds" in body) {
    return "Choose active workspace members as approvers, then save again.";
  }
  return (
    workspaceActionError(status, body) ??
    (status >= 500 ? pipelineSaveUnconfirmed : pipelineSaveRetry)
  );
}
