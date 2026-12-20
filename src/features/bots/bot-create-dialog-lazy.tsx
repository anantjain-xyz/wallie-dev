"use client";

import dynamic from "next/dynamic";

/**
 * Keeps the New bot form out of the Wallie tab's first-load JavaScript: the
 * chat mounts this only once the member chooses New bot.
 */
export const BotCreateDialog = dynamic(
  () => import("./bot-create-dialog").then((module) => module.BotCreateDialog),
  { ssr: false },
);
