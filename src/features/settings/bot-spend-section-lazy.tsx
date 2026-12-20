"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the bot spending form and the owners' spend table out of the
 * Workspace pages' first-load JavaScript. The section reads its data after
 * mount anyway, so loading it lazily adds no extra wait.
 */
export const BotSpendSection = dynamic(
  () => import("./bot-spend-section").then((module) => module.BotSpendSection),
  {
    loading: () => (
      <p aria-busy="true" className="text-sm text-muted" role="status">
        Loading bot spending…
      </p>
    ),
  },
);
