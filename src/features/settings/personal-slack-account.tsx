import "server-only";

import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { PersonalSlackAccountPanel } from "@/features/settings/personal-slack-account-lazy";
import { Section } from "@/features/settings/settings-ui";
import { WorkspaceSettingsLoadError } from "@/features/settings/workspace-settings-load-error";
import { PERSONAL_SLACK_ANCHOR } from "@/lib/routes";

const title = "Slack account";

export async function PersonalSlackAccount({
  slackResult,
  workspaceId,
  workspaceSlug,
}: {
  slackResult?: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const factories = await loadActiveWorkspaceFactoryOptions(workspaceSlug).catch(() => null);
  return (
    <Section
      anchorId={PERSONAL_SLACK_ANCHOR}
      tagline="Link your Slack identity so Wallie treats your Slack requests and reviews as yours."
      title={title}
    >
      {factories === null ? (
        <WorkspaceSettingsLoadError label="Slack accounts" />
      ) : (
        <PersonalSlackAccountPanel
          factoryIds={factories.map(({ id }) => id)}
          result={slackResult ?? null}
          workspaceId={workspaceId}
        />
      )}
    </Section>
  );
}
