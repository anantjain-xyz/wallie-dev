// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/bots/[botId]/messages/route";

import { BotPageContent } from "./bot-page.server";

type Row = Record<string, unknown>;
type Change = { filter: string; table: string; tell: () => void };
const world = vi.hoisted(() => ({
  listeners: [] as Change[],
  reads: Promise.resolve() as Promise<unknown>,
  tables: {} as Record<string, Row[]>,
}));

/** The member's client: filtered, ordered reads of the rows in `world`. */
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from(table: string) {
      let rows = world.tables[table]!;
      const keep = (test: (row: Row) => boolean) => {
        rows = rows.filter(test);
        return query;
      };
      const query = {
        eq: (column: string, value: unknown) => keep((row) => row[column] === value),
        gt: (column: string, value: number) => keep((row) => Number(row[column]) > value),
        in: (column: string, values: unknown[]) => keep((row) => values.includes(row[column])),
        limit: () => query,
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        order: (column: string, { ascending }: { ascending: boolean }) => {
          const sign = ascending ? 1 : -1;
          rows = rows.toSorted((a, b) => sign * (Number(a[column]) - Number(b[column])));
          return query;
        },
        select: () => query,
        then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return query;
    },
    /** `ensure_my_bot`: the member's default bot. */
    rpc: async () => ({ data: world.tables.bots![0], error: null }),
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "member" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: () => {
    throw new Error("redirected");
  },
  useRouter: () => ({}),
}));
vi.mock("@/features/workspaces/authenticated-context", async () => {
  const { createSupabaseServerClient } = await import("@/lib/supabase/server");
  return {
    isWorkspaceOperator: () => true,
    loadAuthenticatedWorkspaceContext: async () => ({
      currentMember: { is_active: true, kind: "human" },
      supabase: await createSupabaseServerClient(),
      workspace: { id: "workspace", slug: "paper" },
    }),
  };
});
vi.mock("@/lib/supabase/public-config-provider", () => {
  const config = {};
  return { useSupabasePublicConfig: () => config };
});
vi.mock("./bot-reply-stream-subscription", () => ({ subscribeBotReplyStream: () => () => {} }));
/** Realtime: remembers what the page listens to. */
vi.mock("@/lib/supabase/deferred-browser", () => ({
  loadSupabaseBrowserClient: () => {},
  subscribeDeferredAuthenticatedChannel: (_client: unknown, open: (client: unknown) => unknown) => {
    const channel = {
      on(_kind: string, { filter, table }: Omit<Change, "tell">, tell: () => void) {
        world.listeners.push({ filter, table, tell });
        return channel;
      },
    };
    open({ channel: () => channel });
    return () => {};
  },
}));
/** Recovery that reads at once when a signal arrives. */
vi.mock("@/features/wallie/realtime-recovery-context", () => {
  type Registration = {
    refresh: (signal: AbortSignal) => Promise<void>;
    subscribe: (onStatus: () => void, isCurrent: () => boolean) => void;
  };
  let page: Registration;
  const recovery = {
    invalidate: () => {
      world.reads = world.reads.then(() => page.refresh(new AbortController().signal));
    },
    register: (registration: Registration) => {
      page = registration;
      registration.subscribe(
        () => {},
        () => true,
      );
      return () => {};
    },
  };
  return { useRealtimeRecovery: () => ({ connection: "live", recovery }) };
});

const WORKSPACE = "workspace";
const uuid = (kind: string, index: number) =>
  `${kind}0750000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const BOT = uuid("b", 1);

/** What can happen to a session outside the thread, and whether its notice then still asks. */
const elsewhere = {
  approved: { asks: false, session: { phase_status: "approved" } },
  archived: { asks: false, session: { archived_at: "2026-12-20T12:00:00.000Z" } },
  "sent back": { asks: false, session: { phase_status: "in_progress" } },
  "given a newer artifact": { asks: false, session: { current_artifact_id: uuid("a", 99) } },
  renamed: { asks: true, session: { title: "Another title" } },
} as const;
type Event = keyof typeof elsewhere | "answered";

function seed(kinds: readonly ("review_ready" | "clarification_asked")[]) {
  const createdAt = new Date().toISOString();
  world.listeners = [];
  world.tables = {
    bot_messages: kinds.map((event, index) => ({
      author: "system",
      body_md: "Waiting.",
      bot_id: BOT,
      created_at: createdAt,
      id: uuid("d", index),
      kind: "notice",
      payload: {
        artifact: { id: uuid("a", index), version: 1 },
        clarification_id: event === "clarification_asked" ? uuid("c", index) : undefined,
        code: "session_event",
        event,
        session: {
          id: uuid("e", index),
          number: index + 1,
          path: `/w/paper/sessions/${index + 1}`,
          title: "Export",
        },
      },
      request_id: uuid("f", index),
      sequence: index + 1,
      turn_id: null,
    })),
    bot_turns: [],
    bots: [
      {
        color: "indigo",
        id: BOT,
        is_default: true,
        job: "",
        look: "classic",
        name: "Wallie",
        status: "active",
        workspace_id: WORKSPACE,
      },
    ],
    session_specification_clarifications: kinds.flatMap((event, index) =>
      event === "clarification_asked"
        ? [{ id: uuid("c", index), session_id: uuid("e", index), status: "pending" }]
        : [],
    ),
    sessions: kinds.map((_, index) => ({
      archived_at: null,
      current_artifact_id: uuid("a", index),
      id: uuid("e", index),
      phase_status: "awaiting_review",
      workspace_id: WORKSPACE,
    })),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("bot thread waiting invariants", () => {
  // Fix: d5033077 (#1330)
  it("stops listing a review or question as soon as its session is reported to have moved on elsewhere, and keeps the rest", async () => {
    vi.stubGlobal("fetch", async (path: string) =>
      GET(new Request(new URL(path, "http://localhost")), {
        params: Promise.resolve({ botId: BOT }),
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("review_ready" as const, "clarification_asked" as const), {
          minLength: 1,
          maxLength: 4,
        }),
        fc.array(
          fc.record({
            event: fc.constantFrom<Event[]>("answered", ...(Object.keys(elsewhere) as Event[])),
            pick: fc.nat(3),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (kinds, events) => {
          seed(kinds);
          const view = render(await BotPageContent({ workspaceSlug: "paper" }));
          const waiting = () =>
            [...view.container.querySelectorAll("[data-bot-waiting-chip]")].map((chip) =>
              Number(/#(\d+)/.exec(chip.textContent)?.[1]),
            );
          await act(async () => world.reads);
          const asking = new Set(kinds.map((_, index) => index + 1));
          expect(waiting()).toEqual([...asking]);

          // Every run also approves the first session.
          for (const { event, pick } of [...events, { event: "approved" as const, pick: 0 }]) {
            const index = pick % kinds.length;
            const session = world.tables.sessions![index]!;
            const question = world.tables.session_specification_clarifications!.find(
              ({ session_id }) => session_id === session.id,
            );
            if (event === "answered") {
              if (question) question.status = "answered";
              if (question) asking.delete(index + 1);
            } else {
              Object.assign(session, elsewhere[event].session);
              if (!elsewhere[event].asks) asking.delete(index + 1);
            }
            await act(async () => {
              for (const { filter, table, tell } of world.listeners)
                if (table === "sessions" && filter === `workspace_id=eq.${WORKSPACE}`) tell();
              await world.reads;
            });
            expect(waiting()).toEqual([...asking]);
          }
          view.unmount();
        },
      ),
      { numRuns: 25 },
    );
  });
});
