"use client";

import type { ReactNode } from "react";

import { GitHubConnectionPanel } from "@/features/github/github-connection-panel";
import type { SettingsPageData } from "@/features/settings/data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { Section } from "@/features/settings/settings-ui";

type GitHubInstallSectionProps = {
  canManage: boolean;
  disconnectForm?: ReactNode;
  feedback?: ReactNode;
  github: SettingsPageData["github"];
  linkExistingForm?: ReactNode;
  onGithubChange?: (github: SettingsPageData["github"]) => void;
  setFlashMessage: (message: FlashMessage) => void;
  workspaceId: string;
};

export function GitHubInstallSection({
  canManage,
  disconnectForm,
  feedback,
  github,
  linkExistingForm,
  onGithubChange,
  setFlashMessage,
  workspaceId,
}: GitHubInstallSectionProps) {
  return (
    <Section
      anchorId="github"
      disclosure={{
        attention: github.installation?.suspended ? "Suspended" : undefined,
        open: Boolean(feedback),
        summary: github.installation
          ? `${github.installation.targetName} · ${github.installation.suspended ? "Suspended" : "Connected"}`
          : "Not connected",
      }}
      title="GitHub"
    >
      {feedback}
      <GitHubConnectionPanel
        canManage={canManage}
        disconnectForm={disconnectForm}
        github={github}
        linkExistingForm={linkExistingForm}
        onChange={onGithubChange}
        setFlashMessage={setFlashMessage}
        source="settings"
        workspaceId={workspaceId}
      />
    </Section>
  );
}
