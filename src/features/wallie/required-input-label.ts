/** Why an automatic repair ran, from its own record; its key says `ci-repair` either way. */
export type RepairReason = "ci_failure" | "review_comments";

type RequiredInputLabel = { label: string; records?: [name: string, value: string][] };

const fixedLabels = new Map([
  ["session/title", "Session title"],
  ["session/prompt", "Session prompt"],
  ["specification/clarification-available", "Whether a clarification could be asked"],
  ["specification/prior-draft", "Previous draft"],
  ["specification/clarification-history", "Clarification history"],
]);

const repairLabels: Record<RepairReason, string> = {
  ci_failure: "Failed CI to repair",
  review_comments: "Review comments to repair",
};

/** The name and record IDs behind a stored input key. An unknown key is shown as recorded. */
export function requiredInputLabel(key: string, repairReason?: RepairReason): RequiredInputLabel {
  const fixed = fixedLabels.get(key);
  if (fixed) return { label: fixed };

  const [kind, ...parts] = key.split("/");
  if (kind === "feedback" && parts.length >= 2) {
    const [source, id, version] = parts;
    if (source === "batch") return { label: "Feedback", records: [["Feedback ID", id]] };
    if (source === "artifact" && version)
      return { label: `Feedback on version ${version}`, records: [["Feedback ID", id]] };
    if (source === "ci-repair")
      return {
        label: repairReason ? repairLabels[repairReason] : "Automatic repair evidence",
        records: [["Repair ID", id]],
      };
  }
  if (kind === "predecessor" && parts.length === 5) {
    const [stageId, stageSlug, approvalId, artifactId, version] = parts;
    return {
      label: `Approved ${stageSlug} · Version ${version}`,
      records: [
        ["Stage ID", stageId],
        ["Approval ID", approvalId],
        ["Artifact ID", artifactId],
      ],
    };
  }
  if (kind === "approved-scope" && parts.length === 4) {
    const [approvalId, artifactId, version] = parts;
    return {
      label: `Approved scope · Version ${version}`,
      records: [
        ["Approval ID", approvalId],
        ["Artifact ID", artifactId],
      ],
    };
  }
  if (kind === "repository" && parts.length === 2) {
    const [repositoryId, commitSha] = parts;
    return {
      label: "Read-only context repository",
      records: [
        ["Repository ID", repositoryId],
        ["Commit", commitSha],
      ],
    };
  }
  if (kind === "workflow-review" && parts.length === 1)
    return { label: "Workflow review findings", records: [["Repair receipt ID", parts[0]]] };
  return { label: key };
}
