"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the archived bots' avatars out of Settings' first-load JavaScript.
 * The list comes from the browser's bot subscription, so nothing renders it
 * on the server; the placeholder holds one row's height.
 */
export const ArchivedBotsPanel = dynamic(
  () => import("./bot-list-archived").then((module) => module.ArchivedBotsPanel),
  {
    ssr: false,
    loading: () => <div aria-hidden="true" className="h-[3.3125rem] border-b border-border" />,
  },
);
