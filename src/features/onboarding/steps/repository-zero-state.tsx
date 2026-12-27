"use client";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { useEffect, useEffectEvent, useRef } from "react";

import { Button, ButtonAnchor } from "@/components/ui/button";
import type { GitHubRepositorySyncResponse } from "@/features/github/contracts";
import { githubDeploymentSetup } from "@/features/github/deployment-setup-copy";
import {
  mergeRefreshedRepositories,
  primaryProfileForRepositories,
} from "@/features/github/github-connection-panel";
import type { RepositoryZeroState } from "@/features/onboarding/github-setup-health";
import { applyGitHubSetupHealth } from "@/features/onboarding/repository-health";
import { notifySessionRepositoriesChanged } from "@/features/sessions/session-repository-cache-events";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";

import type { OnboardingStepProps } from "./types";

/** Coalesces the `visibilitychange` and `focus` events one return to the tab fires. */
export const REPOSITORY_RETURN_REFRESH_DELAY_MS = 600;

type RefreshMode = "auto" | "manual";

type RepositoryZeroStateProps = Pick<
  OnboardingStepProps,
  "data" | "isSaving" | "onDataChange" | "onRepositorySetupMessage" | "onSelectStep"
> & { state: RepositoryZeroState };

/**
 * The Repository step before there is a repository to prepare. Without a GitHub App
 * installation it points back to the GitHub step. With one that can't see any repository,
 * it links to the installation's configure page on GitHub and re-syncs the list, by hand or
 * when the person comes back to this tab.
 */
export function RepositoryZeroStatePanel({
  data,
  isSaving,
  onDataChange,
  onRepositorySetupMessage,
  onSelectStep,
  state,
}: RepositoryZeroStateProps) {
  const installation = data.github.installation;
  const workspaceId = data.workspace.id;
  const canRefresh = state === "no-repositories" && data.canManage;
  const refreshModeRef = useRef<RefreshMode>("manual");

  const refresh = useApiAction<GitHubRepositorySyncResponse, [RefreshMode]>({
    call: (mode) => {
      refreshModeRef.current = mode;
      // The same sync the GitHub connection panel's Refresh repositories runs.
      return fetch("/api/github/refresh-repositories", {
        body: JSON.stringify({ workspaceId }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
    },
    errorText: "Couldn’t refresh repositories. Check the GitHub installation and try again.",
    safeError: {
      messages: {
        missing_config: githubDeploymentSetup,
        "Install the GitHub App for this workspace before refreshing repositories.":
          "Install the GitHub App before refreshing repositories.",
      },
    },
    onSuccess: (payload) => {
      onDataChange((currentData) => {
        const repositories = mergeRefreshedRepositories(
          payload.repositories,
          currentData.github.repositories,
        );
        const github = {
          ...currentData.github,
          installation: payload.installation,
          primaryProfile: primaryProfileForRepositories(currentData.github, repositories),
          repositories,
        };
        return {
          ...currentData,
          github,
          setupHealth: applyGitHubSetupHealth(
            currentData.setupHealth,
            github,
            currentData.onboarding.selectedGithubRepositoryId,
          ),
        };
      });
      notifySessionRepositoriesChanged(workspaceId);
    },
    // A refresh started by returning to the tab only speaks up when repositories appear:
    // a failure or an unchanged empty list there must not stack messages on every return.
    setFlashMessage: (message: FlashMessage) => {
      if (refreshModeRef.current === "manual" || message.kind === "success") {
        onRepositorySetupMessage(message);
      }
    },
    successText: (payload, [mode]) =>
      payload.repositories.some((repository) => !repository.isArchived)
        ? "Repositories refreshed."
        : mode === "manual"
          ? "Refreshed. GitHub still shows no repositories for this installation."
          : null,
  });
  const refreshOnReturn = useEffectEvent(() => void refresh.run("auto"));

  useEffect(() => {
    if (!canRefresh) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function scheduleRefresh() {
      if (document.visibilityState !== "visible") return;
      clearTimeout(timer);
      timer = setTimeout(refreshOnReturn, REPOSITORY_RETURN_REFRESH_DELAY_MS);
    }
    document.addEventListener("visibilitychange", scheduleRefresh);
    window.addEventListener("focus", scheduleRefresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", scheduleRefresh);
      window.removeEventListener("focus", scheduleRefresh);
    };
  }, [canRefresh]);

  if (state === "no-github" || !installation) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
        <p className="type-secondary max-w-[64ch] flex-1 basis-56 text-muted">
          Wallie lists the repositories you give the GitHub App access to. Connect GitHub first.
        </p>
        <Button
          className="ui-button-primary ml-auto min-h-11 shrink-0"
          onClick={() => onSelectStep("github")}
          type="button"
        >
          Connect GitHub
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <p className="type-secondary max-w-[68ch] text-muted">
        {installation.suspended ? (
          <>
            The GitHub App installation on <span translate="no">{installation.targetName}</span> is
            suspended. Restore it on GitHub, then refresh repositories.
          </>
        ) : (
          <>
            The GitHub App on <span translate="no">{installation.targetName}</span> can’t see any
            repositories yet. Choose the repositories Wallie can use on GitHub. This list refreshes
            when you come back.
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ButtonAnchor
          className="ui-button-primary min-h-11"
          href={installation.installationUrl}
          rel="noreferrer"
          target="_blank"
        >
          {installation.suspended ? "Restore access on GitHub" : "Choose repositories on GitHub"}
          <ArrowUpRightIcon className="-mr-0.5 ml-0.5 size-3.5" />
          <span className="sr-only"> (opens in a new tab)</span>
        </ButtonAnchor>
        <Button
          className="ui-button min-h-11"
          disabled={!data.canManage || isSaving || refresh.isBusy}
          onClick={() => void refresh.run("manual")}
          type="button"
        >
          {refresh.isBusy ? "Refreshing…" : "Refresh repositories"}
        </Button>
      </div>
    </div>
  );
}
