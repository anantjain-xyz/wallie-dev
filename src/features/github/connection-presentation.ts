import {
  parseGitHubConnectedReason,
  parseGitHubConnectFailureReason,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import type { WorkspaceGitHubData } from "@/features/github/data";
import { githubDeploymentSetup } from "@/features/github/deployment-setup-copy";
import type { FlashMessage } from "@/features/settings/settings-types";

const genericFailure =
  "Couldn’t finish connecting GitHub. Start again with Install GitHub App. If it keeps failing, ask the person who runs Wallie to check the server logs.";

const failureCopy: Record<GitHubConnectFailureReason, string> = {
  denied:
    "GitHub didn’t grant access, so nothing was connected. Start again with Install GitHub App when you’re ready.",
  authorization_failed:
    "GitHub didn’t finish authorizing Wallie. Start again with Install GitHub App.",
  installation_not_visible:
    "The GitHub account you authorized with can’t access this installation. Sign in to GitHub as the account or organization owner that installed the app, then try again.",
  installation_suspended:
    "This GitHub App installation is suspended. Unsuspend it in the installation’s settings on GitHub, then try again.",
  wrong_app:
    "That installation belongs to a different GitHub App. Install this deployment’s Wallie app instead.",
  unsupported_account:
    "Wallie can connect GitHub App installations on personal accounts and organizations only.",
  not_account_owner:
    "Only the owner of this personal GitHub account can connect it. Sign in to GitHub as that account, then try again.",
  not_org_admin:
    "Only an owner of this GitHub organization can connect its installation. Ask an organization owner to connect GitHub for this workspace.",
  github_unavailable:
    "GitHub didn’t respond in time. Wait a minute, then try Install GitHub App again.",
  workspace_has_other_installation:
    "This workspace already uses a different GitHub installation. To switch, use Disconnect in Workspace → Integrations → GitHub, then connect the new one. To change repositories, use Manage on GitHub.",
};

export function githubReturnFeedback(
  status: string | string[] | null | undefined,
  installation: WorkspaceGitHubData["installation"],
  reason?: string | string[] | null,
): FlashMessage | null {
  switch (status) {
    case "connected":
      if (!installation || installation.suspended) {
        return {
          kind: "error",
          text: "Wallie couldn’t confirm the GitHub connection. Check the installation, then refresh repositories.",
        };
      }
      return parseGitHubConnectedReason(reason) === "repositories_unsynced"
        ? {
            kind: "info",
            text: "GitHub connected, but Wallie couldn’t load its repositories yet. Use Refresh repositories to try again.",
          }
        : { kind: "success", text: "GitHub connected. Repositories synced." };
    case "disconnected":
      return installation
        ? null
        : {
            kind: "success",
            text: "GitHub is disconnected from this workspace and its repository settings were removed. Other workspaces linked to the same installation keep their access.",
          };
    case "config_missing":
      return { kind: "error", text: githubDeploymentSetup };
    case "invalid_state":
      return {
        kind: "error",
        text: "Wallie couldn’t verify the installation request. Start again with Install GitHub App.",
      };
    case "failed": {
      const failureReason = parseGitHubConnectFailureReason(reason);
      return { kind: "error", text: failureReason ? failureCopy[failureReason] : genericFailure };
    }
    default:
      return null;
  }
}
