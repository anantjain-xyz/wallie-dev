import {
  BOT_MANAGEMENT_ERROR_STATUS,
  type BotManagementErrorCode,
} from "@/features/bots/bot-management-contracts";

const MESSAGES = {
  not_found: "Bot not found.",
  invalid_name: "Invalid bot name.",
  invalid_instructions: "Invalid instructions.",
  invalid_job: "Invalid job.",
  invalid_look: "Unknown look.",
  invalid_color: "Unknown colour.",
  name_taken: "You already have a bot with this name.",
  limit_reached: "Too many active bots.",
  total_limit_reached: "Too many bots.",
  default_bot: "The default bot keeps its name, look and colour.",
  archived: "This bot is archived.",
  request_conflict: "This request id was already used for different input.",
  workspace_deleting: "This workspace is being deleted.",
  unauthenticated: "Unauthorized.",
  invalid_request: "Invalid request.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not change the bot.",
} as const satisfies Record<BotManagementErrorCode, string>;

/** The error answer of a bot-management route; `messages` replaces words that differ there. */
export function botManagementFailure(
  code: BotManagementErrorCode,
  messages: Partial<Record<BotManagementErrorCode, string>> = {},
) {
  return Response.json(
    { code, error: messages[code] ?? MESSAGES[code] },
    {
      status: BOT_MANAGEMENT_ERROR_STATUS[code],
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
