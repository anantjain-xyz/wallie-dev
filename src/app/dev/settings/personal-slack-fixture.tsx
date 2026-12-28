"use client";

import { useState } from "react";

import { PersonalSlackAccountPanel } from "@/features/settings/personal-slack-account-lazy";
import { Section } from "@/features/settings/settings-ui";
import { PERSONAL_SLACK_ANCHOR } from "@/lib/routes";

const northwind = {
  id: "66666666-6666-4666-8666-666666666661",
  userId: "U0123456789",
  installationId: "66666666-6666-4666-8666-666666666662",
  teamId: "T0123456789",
  teamName: "Northwind",
};

/** Settings → Slack account for a member who linked Slack and then lost their last factory. */
export function PersonalSlackFixture({ workspaceId }: { workspaceId: string }) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const endpoint = `/api/workspaces/${workspaceId}/slack-links`;
    const realFetch = window.fetch.bind(window);
    let links = [northwind];
    window.fetch = (input, init) => {
      if (input !== endpoint) return realFetch(input, init);
      if (init?.method !== "DELETE") return Promise.resolve(Response.json({ links }));
      links = [];
      return Promise.resolve(Response.json({ revoked: true }));
    };
    return null;
  });
  return (
    <Section
      anchorId={PERSONAL_SLACK_ANCHOR}
      tagline="Link your Slack identity so Wallie treats your Slack requests and reviews as yours."
      title="Slack account"
    >
      <PersonalSlackAccountPanel factoryIds={[]} result={null} workspaceId={workspaceId} />
    </Section>
  );
}
