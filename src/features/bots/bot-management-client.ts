"use client";

import {
  botApiPath,
  botArchiveApiPath,
  botManagementErrorFromResponse,
  botsApiPath,
  type BotListEntry,
  type BotManagementErrorCode,
  type BotProfile,
  type BotProfilePatch,
} from "./bot-management-contracts";
import type { BotColor, BotLook } from "@/lib/bots/appearance";

export type BotManagementResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: BotManagementErrorCode };

async function send<T>(path: string, init: RequestInit): Promise<BotManagementResult<T>> {
  try {
    const response = await fetch(path, { cache: "no-store", ...init });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok)
      return { ok: false, error: botManagementErrorFromResponse(response.status, body) };
    return { ok: true, value: body as T };
  } catch {
    return { ok: false, error: "network" };
  }
}

const json = { "Content-Type": "application/json" };

/**
 * `POST /api/bots`. Resending the same request id with the same input answers
 * the same bot. `job`, `look` and `color` are optional (no job, classic,
 * indigo); they count as input for the request id.
 */
export async function createBotFromClient(input: {
  workspaceId: string;
  name: string;
  instructions: string;
  requestId: string;
  job?: string;
  look?: BotLook;
  color?: BotColor;
}) {
  const result = await send<{ bot: BotListEntry }>(botsApiPath(), {
    body: JSON.stringify(input),
    headers: json,
    method: "POST",
  });
  return result.ok ? ({ ok: true, value: result.value.bot } as const) : result;
}

/** `PATCH /api/bots/<botId>`; answers the stored (trimmed) name. */
export async function renameBotFromClient(botId: string, name: string) {
  const result = await send<{ bot: { id: string; name: string } }>(botApiPath(botId), {
    body: JSON.stringify({ name }),
    headers: json,
    method: "PATCH",
  });
  return result.ok ? ({ ok: true, value: result.value.bot.name } as const) : result;
}

/**
 * `PATCH /api/bots/<botId>` with any of the job, look and colour (and,
 * optionally, the name) in one change; answers the stored (normalized)
 * profile. The default bot keeps its name, look and colour (`default_bot`).
 */
export async function updateBotProfileFromClient(
  botId: string,
  patch: BotProfilePatch & ({ job: string } | { look: BotLook } | { color: BotColor }),
) {
  const result = await send<{ bot: BotProfile }>(botApiPath(botId), {
    body: JSON.stringify(patch),
    headers: json,
    method: "PATCH",
  });
  return result.ok ? ({ ok: true, value: result.value.bot } as const) : result;
}

/** `POST` (archive) or `DELETE` (unarchive) `/api/bots/<botId>/archive`. */
export async function setBotArchivedFromClient(botId: string, archived: boolean) {
  const result = await send<{ bot: { id: string; status: "active" | "archived" } }>(
    botArchiveApiPath(botId),
    { method: archived ? "POST" : "DELETE" },
  );
  return result.ok ? ({ ok: true, value: result.value.bot.status } as const) : result;
}
