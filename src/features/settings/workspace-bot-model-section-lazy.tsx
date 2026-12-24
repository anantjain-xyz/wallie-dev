"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the bot model picker out of Workspace → General's first-load
 * JavaScript. The section reads its data after mount anyway, so loading it
 * lazily adds no extra wait.
 */
export const WorkspaceBotModelSection = dynamic(
  () => import("./workspace-bot-model-section").then((module) => module.WorkspaceBotModelSection),
  {
    loading: () => (
      <p aria-busy="true" className="text-sm text-muted" role="status">
        Loading the bot model…
      </p>
    ),
  },
);
