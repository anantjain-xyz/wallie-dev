"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the Details panel (profile, instructions, model, memory and usage) out of the Wallie
 * tab's first-load JavaScript: the chat mounts this only once the member opens it.
 */
export const BotDetailsPanel = dynamic(
  () => import("./bot-details-panel").then((module) => module.BotDetailsPanel),
  { ssr: false },
);
