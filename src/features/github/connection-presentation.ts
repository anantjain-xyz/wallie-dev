import {
  parseGitHubConnectedReason,
  parseGitHubConnectFailureReason,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import type { WorkspaceGitHubData } from "@/features/github/data";
import { githubDeploymentSetup } from "@/features/github/deployment-setup-copy";
import type { FlashMessage } from "@/features/settings/settings-types";

type FailureCopy = {
  /** After the GitHub install page flow: retry with Install GitHub App. */
  install: string;
  /** After linking an installation already on GitHub, when the retry differs. */
  link?: string;
};

const genericFailure: FailureCopy = {
  install:
    "Couldn’t finish connecting GitHub. Start again with Install GitHub App. If it keeps failing, ask the person who runs Wallie to check the server logs.",
  link: "Couldn’t finish linking GitHub. Try Link again. If it keeps failing, ask the person who runs Wallie to check the server logs.",
};

const failureCopy: Record<GitHubConnectFailureReason, FailureCopy> = {
  denied: {
    install:
      "GitHub didn’t grant access, so nothing was connected. Start again with Install GitHub App when you’re ready.",
    link: "GitHub didn’t grant access, so nothing was linked. Try Link again when you’re ready.",
  },
  authorization_failed: {
    install: "GitHub didn’t finish authorizing Wallie. Start again with Install GitHub App.",
    link: "GitHub didn’t finish authorizing Wallie. Try Link again.",
  },
  installation_not_visible: {
    install:
      "The GitHub account you authorized with can’t access this installation. Sign in to GitHub as the account or organization owner that installed the app, then try again.",
    link: "The GitHub account you authorized with can’t access this installation. Sign in to GitHub as the account’s owner or an owner of the organization, then try Link again.",
  },
  installation_suspended: {
    install:
      "This GitHub App installation is suspended. Unsuspend it in the installation’s settings on GitHub, then try again.",
  },
  wrong_app: {
    install:
      "That installation belongs to a different GitHub App. Install this deployment’s Wallie app instead.",
    link: "That installation belongs to a different GitHub App. Link an installation of this deployment’s Wallie app, or install it.",
  },
  unsupported_account: {
    install:
      "Wallie can connect GitHub App installations on personal accounts and organizations only.",
  },
  not_account_owner: {
    install:
      "Only the owner of this personal GitHub account can connect it. Sign in to GitHub as that account, then try again.",
    link: "Only the owner of this personal GitHub account can link it. Sign in to GitHub as that account, then try Link again.",
  },
  not_org_admin: {
    install:
      "Only an owner of this GitHub organization can connect its installation. Ask an organization owner to connect GitHub for this workspace.",
    link: "Only an owner of this GitHub organization can link its installation. Ask an organization owner to link it for this workspace.",
  },
  github_unavailable: {
    install: "GitHub didn’t respond in time. Wait a minute, then try Install GitHub App again.",
    link: "GitHub didn’t respond in time. Wait a minute, then try Link again.",
  },
  workspace_has_other_installation: {
    install:
      "This workspace already uses a different GitHub installation. To switch, use Disconnect in Workspace → Integrations → GitHub, then connect the new one. To change repositories, use Manage on GitHub.",
  },
  no_linkable_installations: {
    install:
      "Your GitHub account doesn’t own or administer any installation of this app. Use Install GitHub App, or sign in to GitHub as the account or organization owner and find installations again.",
  },
};

function failureText(copy: FailureCopy, flow: "install" | "link") {
  return flow === "link" ? (copy.link ?? copy.install) : copy.install;
}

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
    case "choose":
      return installation
        ? null
        : {
            kind: "info",
            text: "GitHub confirmed your account. Choose the installation to link under “Already installed on GitHub? Link it”.",
          };
    case "not_allowed":
      return {
        kind: "error",
        text: "Only workspace owners and admins can change the GitHub connection, so nothing changed.",
      };
    case "invalid_state":
      // The flow that failed may be an install or a link, so the retry is neutral.
      return {
        kind: "error",
        text: "Wallie couldn’t verify the GitHub request, so nothing changed. Start connecting GitHub again.",
      };
    case "failed":
    case "link_failed": {
      const failureReason = parseGitHubConnectFailureReason(reason);
      const copy = failureReason ? failureCopy[failureReason] : genericFailure;
      return {
        kind: "error",
        text: failureText(copy, status === "link_failed" ? "link" : "install"),
      };
    }
    default:
      return null;
  }
}
