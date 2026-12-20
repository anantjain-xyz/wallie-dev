"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the settings form and usage block out of the Wallie tab's first-load
 * JavaScript: the chat mounts this only once the member opens Settings.
 */
export const BotSettingsDialog = dynamic(
  () => import("./bot-settings-dialog").then((module) => module.BotSettingsDialog),
  { ssr: false },
);
