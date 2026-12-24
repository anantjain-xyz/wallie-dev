"use client";

import type { BotBriefsPayload } from "@/features/bots/bot-briefs-contracts";
import type { BotNotesPayload } from "@/features/bots/bot-memory-contracts";
import type { BotModelPayload } from "@/features/bots/bot-model-contracts";
import type { BotSettingsPayload, BotUsageWindow } from "@/features/bots/bot-settings-contracts";
import type { BotThreadSummaryPayload } from "@/features/bots/bot-summary-contracts";
import type { BotListEntry } from "@/features/bots/bot-management-contracts";
import { normalizeBotJob } from "@/lib/bots/appearance";
import type { BotMemberSpend } from "@/lib/bots/spend-contracts";

/**
 * A stand-in for the bot routes the Details panel and New bot call, so the
 * fixtures run the real components without a server. Answers come after a
 * short wait, so saving states can be seen. Names used by the fixture's other
 * bots ("Wallie", "Research") are refused as taken.
 */

const usageWindow = (
  name: BotUsageWindow["window"],
  since: string,
  replies: number,
  calls: number,
  cost: number,
): BotUsageWindow => ({
  window: name,
  since,
  turns: { finished: replies, succeeded: replies - 1, failed: 1, canceled: 0 },
  modelCalls: calls,
  inputTokens: { sum: calls * 2_050, recordedCalls: calls, notRecordedCalls: 0 },
  outputTokens: { sum: calls * 140, recordedCalls: calls, notRecordedCalls: 0 },
  costUsd: { sum: cost, recordedCalls: calls, notRecordedCalls: 0 },
});

const axis = (sum: number, calls: number) => ({ sum, recordedCalls: calls, notRecordedCalls: 0 });

const spend: BotMemberSpend = {
  asOf: "2026-12-19T16:00:00.000Z",
  since: "2026-12-18T16:00:00.000Z",
  limits: { dailyLimitUsd: 5, dailyModelCalls: 2_000, defaultDailyModelCalls: 2_000 },
  bots: 3,
  modelCalls: 37,
  inputTokens: axis(75_850, 37),
  outputTokens: axis(5_180, 37),
  costUsd: axis(0.42, 37),
  spendLimitReached: false,
  callLimitReached: false,
  spendRetryAt: null,
  callsRetryAt: null,
};

const settings = (instructions: string): BotSettingsPayload => ({
  instructions,
  instructionsRevision: 3,
  usage: {
    asOf: "2026-12-19T16:00:00.000Z",
    windows: [
      usageWindow("24h", "2026-12-18T16:00:00.000Z", 14, 37, 0.42),
      usageWindow("7d", "2026-12-12T16:00:00.000Z", 61, 148, 1.86),
      usageWindow("30d", "2026-11-19T16:00:00.000Z", 212, 540, 6.31),
    ],
    activeTurns: 0,
    latestAnswer: { at: "2026-12-19T15:58:00.000Z", model: "openrouter/auto" },
  },
  spend,
});

const notes: BotNotesPayload = {
  limit: 30,
  notes: [
    {
      id: "00000000-0000-4000-b000-000000000001",
      text: "Prefers short answers with the blocker first.",
      savedAt: "2026-12-18T16:09:00.000Z",
    },
    {
      id: "00000000-0000-4000-b000-000000000002",
      text: "Calls the staging factory “blue” and production “green”.",
      savedAt: "2026-12-18T11:30:00.000Z",
    },
  ],
};

const summary: BotThreadSummaryPayload = {
  summary: {
    text: "Asked about the billing webhook migration (#131) twice; it keeps timing out on the payments sandbox. Approved the nightly sync work (#128). Wants blockers listed first.",
    coversThroughSequence: 48,
    coversThroughAt: "2026-12-17T15:42:00.000Z",
    writtenAt: "2026-12-19T09:05:00.000Z",
  },
};

const TAKEN = new Set(["wallie", "research"]);
const WAIT_MS = 350;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    status,
  });
}

type Profile = { id: string; name: string; job: string; look: string; color: string };

/**
 * Replaces `fetch` for `/api/bots…` until the returned function restores it.
 * `instructions` is what the settings route answers; `bots` seeds profiles
 * the PATCH route edits.
 */
export function installBotFixtureApi({
  bots,
  instructions = "Short answers. Blocker first.",
}: {
  bots: Profile[];
  instructions?: string;
}) {
  const original = globalThis.fetch;
  const profiles = new Map(bots.map((bot) => [bot.id, { ...bot }]));
  let revision = 3;
  let stored = instructions;

  async function answer(path: string, init: RequestInit | undefined): Promise<Response> {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const [, , , botId, part, extra] = path.split("/");
    if (path === "/api/bots" && method === "POST") {
      const name = String(body.name ?? "").trim();
      if (TAKEN.has(name.toLowerCase())) return json({ code: "name_taken" }, 409);
      const bot: BotListEntry = {
        id: "00000000-0000-4000-8000-0000000000f1",
        name,
        isDefault: false,
        status: "active",
        unread: 0,
        lastActivityAt: null,
        job: normalizeBotJob(String(body.job ?? "")),
        look: (body.look as BotListEntry["look"]) ?? "classic",
        color: (body.color as BotListEntry["color"]) ?? "indigo",
        preview: null,
        hasActiveTurn: false,
      };
      return json({ bot });
    }
    const profile = botId ? profiles.get(decodeURIComponent(botId)) : undefined;
    if (!profile) return json({ code: "not_found" }, 404);
    if (part === undefined && method === "PATCH") {
      if (typeof body.name === "string") {
        const name = body.name.trim();
        if (TAKEN.has(name.toLowerCase()) && name.toLowerCase() !== profile.name.toLowerCase())
          return json({ code: "name_taken" }, 409);
        profile.name = name;
      }
      if (typeof body.job === "string") profile.job = normalizeBotJob(body.job);
      if (typeof body.look === "string") profile.look = body.look;
      if (typeof body.color === "string") profile.color = body.color;
      return json({ bot: { ...profile } });
    }
    if (part === "archive") {
      return json({ bot: { id: profile.id, status: method === "POST" ? "archived" : "active" } });
    }
    if (part === "settings") {
      if (method === "PUT") {
        stored = String(body.instructions ?? "");
        revision += 1;
        return json({ instructions: stored, instructionsRevision: revision });
      }
      return json({ ...settings(stored), instructionsRevision: revision });
    }
    if (part === "model") {
      if (method === "PUT") return json({ model: body.model ?? null, revision: 1 });
      return json({ model: null, revision: 0, workspaceDefault: null } satisfies BotModelPayload);
    }
    if (part === "briefs") {
      const briefs: BotBriefsPayload = {
        enabled: method === "PUT" ? Boolean(body.enabled) : true,
        revision: 1,
        lastDay: { queued: 3, cap: 30 },
      };
      return json(method === "PUT" ? { ...briefs, canceledTurns: 0 } : briefs);
    }
    if (part === "notes") {
      if (method === "DELETE" && extra) return json({ status: "forgotten", message: null });
      return json(notes);
    }
    if (part === "summary") {
      if (method === "DELETE") return json({ status: "cleared" });
      return json(summary);
    }
    return json({ code: "not_found" }, 404);
  }

  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      location.origin,
    );
    if (!url.pathname.startsWith("/api/bots")) return original(input, init);
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    return answer(url.pathname, init);
  };
  return () => {
    globalThis.fetch = original;
  };
}
