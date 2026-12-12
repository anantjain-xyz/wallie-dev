"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the Slack contracts and connector helpers out of the Settings page's
 * first-load JavaScript; the server still renders the panel's loading state.
 */
export const PersonalSlackAccountPanel = dynamic(
  () => import("./personal-slack-account-panel").then((module) => module.PersonalSlackAccountPanel),
  {
    loading: () => (
      <p className="text-sm text-muted" role="status">
        Loading Slack accounts…
      </p>
    ),
  },
);
