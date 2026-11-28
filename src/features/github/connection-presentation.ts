import type { WorkspaceGitHubData } from "@/features/github/data";
import type { FlashMessage } from "@/features/settings/settings-types";

export const githubDeploymentSetup =
  "This Wallie deployment needs a GitHub App. Ask the person who runs Wallie to configure it.";

export function githubReturnFeedback(
  status: string | string[] | null | undefined,
  installation: WorkspaceGitHubData["installation"],
): FlashMessage | null {
  switch (status) {
    case "connected":
      return installation && !installation.suspended
        ? { kind: "success", text: "GitHub connected. Repositories synced." }
        : {
            kind: "error",
            text: "Wallie couldn’t confirm the GitHub connection. Check the installation, then refresh repositories.",
          };
    case "config_missing":
      return { kind: "error", text: githubDeploymentSetup };
    case "invalid_state":
      return {
        kind: "error",
        text: "Wallie couldn’t verify the installation request. Start again with Install GitHub App.",
      };
    case "failed":
      return {
        kind: "error",
        text: "Couldn’t finish connecting GitHub. Try installing the app again.",
      };
    default:
      return null;
  }
}
