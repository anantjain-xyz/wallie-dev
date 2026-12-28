import { describe, expect, it, vi } from "vitest";

import { readBotThread, serializeBotMessage } from "./bot-thread.server";

const row = (overrides: Record<string, unknown>) =>
  ({
    id: "m",
    sequence: 1,
    request_id: "r",
    author: "bot",
    kind: "message",
    body_md: "",
    payload: {},
    turn_id: "t",
    created_at: "2026-12-19T10:00:00.000Z",
    ...overrides,
  }) as Parameters<typeof serializeBotMessage>[0];

describe("bot thread serialization", () => {
  it("marks a brief with its session and leaves other bot messages unmarked", () => {
    const session = {
      id: "b0760000-0000-4000-8000-000000000001",
      number: 7,
      title: "Ship it",
      path: "/w/acme/sessions/7",
    };
    const brief = {
      notice_message_id: "b0760000-0000-4000-8000-000000000002",
      event: "review_ready",
      session,
    };
    expect(
      serializeBotMessage(row({ body_md: "**Ready.**", payload: { final: true, brief } })),
    ).toMatchObject({
      view: "bot",
      html: expect.stringContaining("<strong>Ready.</strong>"),
      brief: { event: "review_ready", session },
    });
    expect(serializeBotMessage(row({ body_md: "Hi.", payload: { final: true } }))).toMatchObject({
      view: "bot",
      brief: null,
    });
  });

  it("reads session-event notices, and shows one it cannot read as plain text", () => {
    const session = {
      id: "b0750000-0000-4000-8000-000000000001",
      number: 7,
      title: "Ship it",
      path: "/w/acme/sessions/7",
    };
    expect(
      serializeBotMessage(
        row({
          author: "system",
          kind: "notice",
          turn_id: null,
          body_md: '#7 "Ship it" was approved at its last stage and is done.',
          payload: { code: "session_event", event: "session_done", session },
        }),
      ),
    ).toMatchObject({
      view: "session_event",
      event: {
        event: "session_done",
        session,
        sentence: '#7 "Ship it" was approved at its last stage and is done.',
      },
    });
    expect(
      serializeBotMessage(
        row({
          author: "system",
          kind: "notice",
          turn_id: null,
          body_md: "Something newer.",
          payload: { code: "session_event", event: "session_paused", session },
        }),
      ),
    ).toMatchObject({ view: "notice", text: "Something newer.", notice: { kind: "generic" } });
    // Only the system writes session events.
    expect(
      serializeBotMessage(
        row({
          author: "bot",
          kind: "notice",
          body_md: "Fake.",
          payload: { code: "session_event", event: "session_done", session },
        }),
      ),
    ).toMatchObject({ view: "notice" });
  });

  it("renders only the bot's own messages as sanitized Markdown", () => {
    const message = serializeBotMessage(
      row({
        body_md:
          "**Done** <script>alert(1)</script> [x](javascript:alert(1)) [docs](https://wallie.dev) ![i](https://e.test/i.png)",
      }),
    );
    expect(message.view).toBe("bot");
    const html = message.view === "bot" ? message.html : "";
    expect(html).toContain("<strong>Done</strong>");
    expect(html).not.toMatch(/<script|javascript:|<img/u);
    expect(html).toContain('href="https://wallie.dev"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("keeps user, notice and card bodies as text and parses tool payloads", () => {
    expect(serializeBotMessage(row({ author: "user", body_md: "**x**" }))).toMatchObject({
      view: "user",
      text: "**x**",
    });
    expect(
      serializeBotMessage(
        row({
          author: "system",
          kind: "notice",
          body_md: "No key <b>here</b>.",
          payload: { code: "openrouter_key_required", error_code: "openrouter_key_missing" },
        }),
      ),
    ).toMatchObject({
      view: "notice",
      text: "No key <b>here</b>.",
      notice: { kind: "openrouter_key_required", secretName: "OPENROUTER_API_KEY" },
    });
    expect(
      serializeBotMessage(
        row({
          kind: "tool_step",
          body_md: "Read session #12",
          payload: { tool: "get_session", arguments: { number: 12 }, status: "succeeded" },
        }),
      ),
    ).toMatchObject({
      view: "tool_step",
      step: { tool: "get_session", status: "succeeded", summary: "Read session #12" },
    });
    expect(serializeBotMessage(row({ kind: "card", body_md: "<i>c</i>" }))).toMatchObject({
      view: "card",
      card: { kind: "unknown", sentence: "<i>c</i>" },
    });
  });

  it("turns a card_resolved notice into a resolution, and only from the system", () => {
    const payload = {
      code: "card_resolved",
      card_message_id: "b0730000-0000-4000-8000-000000000001",
      outcome: "failed",
      result_code: "stale",
    };
    expect(
      serializeBotMessage(
        row({ author: "system", kind: "notice", body_md: "Failed.", turn_id: null, payload }),
      ),
    ).toMatchObject({
      view: "card_resolution",
      resolution: {
        cardMessageId: "b0730000-0000-4000-8000-000000000001",
        outcome: "failed",
        resultCode: "stale",
        sentText: null,
      },
    });
    // An edited text card: the text the member sent rides on the resolution.
    expect(
      serializeBotMessage(
        row({
          author: "system",
          kind: "notice",
          body_md: "Failed.",
          turn_id: null,
          payload: { ...payload, result_code: "unconfirmed", sent_text: "Use Postgres." },
        }),
      ),
    ).toMatchObject({
      view: "card_resolution",
      resolution: { outcome: "failed", resultCode: "unconfirmed", sentText: "Use Postgres." },
    });
    expect(
      serializeBotMessage(row({ author: "bot", kind: "notice", body_md: "Failed.", payload })),
    ).toMatchObject({ view: "notice" });
  });

  it("reads memory notices from the system as plain text, and nothing else as one", () => {
    const noteId = "B0730000-0000-4000-8000-00000000000A";
    const payload = {
      code: "memory_saved",
      note_id: noteId,
      note: "Likes **bold** <i>tags</i>",
      step: 1,
    };
    const saved = serializeBotMessage(
      row({ author: "system", kind: "notice", body_md: "Saved to memory: x", payload }),
    );
    expect(saved).toMatchObject({
      view: "memory",
      memory: {
        change: "saved",
        noteId: noteId.toLowerCase(),
        note: "Likes **bold** <i>tags</i>",
        by: null,
      },
    });
    expect(
      serializeBotMessage(
        row({
          author: "system",
          kind: "notice",
          turn_id: null,
          payload: { code: "memory_forgotten", note_id: noteId, note: "x", by: "member" },
        }),
      ),
    ).toMatchObject({ view: "memory", memory: { change: "forgotten", by: "member" } });
    // Only the system writes memory notices; a malformed one falls back to text.
    expect(serializeBotMessage(row({ author: "bot", kind: "notice", payload }))).toMatchObject({
      view: "notice",
    });
    expect(
      serializeBotMessage(
        row({
          author: "system",
          kind: "notice",
          body_md: "Saved",
          payload: { ...payload, note_id: "x" },
        }),
      ),
    ).toMatchObject({ view: "notice", text: "Saved" });
  });

  it("reads a started session from the system only, with nothing to confirm", () => {
    const payload = {
      code: "session_started",
      step: 0,
      session: {
        id: "b0730000-0000-4000-8000-000000000041",
        number: 41,
        title: "CSV export",
        path: "/w/acme/sessions/41",
      },
      factory: { slug: "platform", name: "Platform" },
      input: { title: null, prompt: "Add a CSV export." },
    };
    expect(
      serializeBotMessage(row({ author: "system", kind: "notice", body_md: "Started.", payload })),
    ).toMatchObject({
      view: "session_started",
      start: {
        session: { number: 41 },
        factory: { name: "Platform" },
        prompt: "Add a CSV export.",
      },
    });
    expect(serializeBotMessage(row({ author: "bot", kind: "notice", payload }))).toMatchObject({
      view: "notice",
    });
  });
});

type Call = [string, ...unknown[]];

function fakeClient(tables: Record<string, unknown[]>, failing: readonly string[] = []) {
  const calls: Record<string, Call[]> = {};
  const from = vi.fn((table: string) => {
    calls[table] ??= [];
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "limit", "lt", "gt", "in"]) {
      builder[method] = (...args: unknown[]) => {
        calls[table].push([method, ...args]);
        return builder;
      };
    }
    builder.maybeSingle = async () => ({ data: tables[table][0] ?? null, error: null });
    builder.then = (resolve: (value: unknown) => void) =>
      resolve(
        failing.includes(table)
          ? { data: null, error: { message: "denied" } }
          : { data: tables[table], error: null },
      );
    return builder;
  });
  return { client: { from } as never, calls };
}

describe("readBotThread", () => {
  const bot = {
    id: "b",
    name: "Wallie",
    status: "active",
    is_default: true,
    job: "",
    look: "classic",
    color: "indigo",
  };
  const messages = (sequences: number[]) =>
    sequences.map((sequence) => row({ sequence, author: "user", turn_id: null }));

  it("reads the newest page oldest first, names turn columns, and reports older history", async () => {
    const { client, calls } = fakeClient({
      bots: [bot],
      bot_messages: messages([60, 59, 58]),
      bot_turns: [],
    });
    const page = await readBotThread({
      supabase: client,
      botId: "b",
      window: { direction: "latest" },
    });
    expect(page?.messages.map(({ sequence }) => sequence)).toEqual([58, 59, 60]);
    expect(page?.hasOlder).toBe(false);
    expect(calls.bot_messages).toContainEqual(["order", "sequence", { ascending: false }]);
    expect(calls.bot_messages).toContainEqual(["limit", 51]);
    const turnSelect = calls.bot_turns.find(([method]) => method === "select");
    expect(turnSelect?.[1]).not.toContain("*");
    expect(turnSelect?.[1]).not.toMatch(/attempt_id|lease_id|retry_request_id/u);
    // Try again needs the turn order and which turn retries which.
    expect(turnSelect?.[1]).toContain("queued_at");
    expect(turnSelect?.[1]).toContain("retry_of_turn_id");
    // Brief turns hide their failures and never offer Try again.
    expect(turnSelect?.[1]).toContain("brief_of_message_id");
  });

  it("reads forward after a sequence for catch-up and flags another page", async () => {
    const { client, calls } = fakeClient({
      bots: [bot],
      bot_messages: messages(Array.from({ length: 101 }, (_, index) => 11 + index)),
      bot_turns: [],
    });
    const page = await readBotThread({
      supabase: client,
      botId: "b",
      window: { direction: "after", sequence: 10 },
    });
    expect(page?.messages).toHaveLength(100);
    expect(page?.messages[0].sequence).toBe(11);
    expect(page?.hasMoreNewer).toBe(true);
    expect(calls.bot_messages).toContainEqual(["gt", "sequence", 10]);
    expect(calls.bot_messages).toContainEqual(["order", "sequence", { ascending: true }]);
  });

  it("refreshes the turns a catch-up read names, even when no returned message points at them", async () => {
    const { client, calls } = fakeClient({
      bots: [bot],
      bot_messages: [],
      bot_turns: [
        {
          id: "recent",
          status: "succeeded",
          error_code: null,
          error_detail: null,
          updated_at: "2026-12-19T10:00:00.000Z",
        },
      ],
    });
    await readBotThread({
      supabase: client,
      botId: "b",
      window: { direction: "after", sequence: 10, turnIds: ["stale", "recent"] },
    });
    expect(calls.bot_turns).toContainEqual(["in", "id", ["stale"]]);
  });

  it("says whether the bot is the member's default, and its job, look and colour", async () => {
    const { client } = fakeClient({
      bots: [
        {
          id: "b",
          name: "Research",
          status: "archived",
          is_default: false,
          job: "Find prior art.\nSummarise it.",
          look: "scout",
          color: "teal",
        },
      ],
      bot_messages: [],
      bot_turns: [],
    });
    const page = await readBotThread({
      supabase: client,
      botId: "b",
      window: { direction: "latest" },
    });
    expect(page?.bot).toEqual({
      id: "b",
      name: "Research",
      status: "archived",
      isDefault: false,
      job: "Find prior art.\nSummarise it.",
      look: "scout",
      color: "teal",
    });
  });

  it("reads a look or colour this build does not know as the default", async () => {
    const { client } = fakeClient({
      bots: [{ ...bot, look: "robot", color: "red" }],
      bot_messages: [],
      bot_turns: [],
    });
    const page = await readBotThread({
      supabase: client,
      botId: "b",
      window: { direction: "latest" },
    });
    expect(page?.bot).toMatchObject({ look: "classic", color: "indigo" });
  });

  it("scopes the bot to a workspace only when one is given", async () => {
    const tables = { bots: [bot], bot_messages: [], bot_turns: [] };
    const scoped = fakeClient(tables);
    await readBotThread({
      supabase: scoped.client,
      botId: "b",
      window: { direction: "latest" },
      workspaceId: "w1",
    });
    expect(scoped.calls.bots).toContainEqual(["eq", "workspace_id", "w1"]);

    const unscoped = fakeClient(tables);
    await readBotThread({
      supabase: unscoped.client,
      botId: "b",
      window: { direction: "latest" },
    });
    expect(unscoped.calls.bots).toEqual([
      ["select", "id, name, status, is_default, job, look, color"],
      ["eq", "id", "b"],
    ]);
  });

  it("returns null when RLS hides the bot", async () => {
    const { client } = fakeClient({ bots: [], bot_messages: [], bot_turns: [] });
    expect(
      await readBotThread({ supabase: client, botId: "b", window: { direction: "latest" } }),
    ).toBeNull();
  });

  describe("session review state", () => {
    const S1 = "b0750000-0000-4000-8000-000000000001";
    const S2 = "b0750000-0000-4000-8000-000000000002";
    const S3 = "b0750000-0000-4000-8000-000000000003";
    const A1 = "a0750000-0000-4000-8000-000000000001";
    const notice = (
      sequence: number,
      sessionId: string,
      event: string,
      createdAt = new Date().toISOString(),
    ) =>
      row({
        sequence,
        author: "system",
        kind: "notice",
        turn_id: null,
        created_at: createdAt,
        body_md: "Ready.",
        payload: {
          code: "session_event",
          event,
          session: {
            id: sessionId,
            number: sequence,
            title: "T",
            path: `/w/a/sessions/${sequence}`,
          },
          artifact: { id: A1, version: 1 },
        },
      });
    const tables = (extra: Record<string, unknown[]> = {}) => ({
      bots: [bot],
      bot_turns: [],
      sessions: [
        { id: S1, phase_status: "awaiting_review", archived_at: null, current_artifact_id: A1 },
        { id: S2, phase_status: "approved", archived_at: null, current_artifact_id: A1 },
      ],
      session_specification_clarifications: [{ id: "q1", session_id: S1 }],
      ...extra,
    });

    it("reports the live state of the sessions recent reviews and questions are about", async () => {
      const { client, calls } = fakeClient(
        tables({
          bot_messages: [
            notice(3, S1, "review_ready"),
            notice(2, S2, "clarification_asked"),
            notice(1, S3, "run_failed"),
          ],
        }),
      );
      const page = await readBotThread({
        supabase: client,
        botId: "b",
        window: { direction: "latest" },
      });
      expect(page?.sessionStates).toEqual([
        { sessionId: S1, reviewArtifactId: A1, pendingClarificationIds: ["q1"] },
        // Approved: nothing awaits review.
        { sessionId: S2, reviewArtifactId: null, pendingClarificationIds: [] },
      ]);
      expect(calls.sessions).toContainEqual([
        "select",
        "id, phase_status, archived_at, current_artifact_id",
      ]);
      expect(calls.sessions).toContainEqual(["in", "id", [S1, S2]]);
      expect(calls.session_specification_clarifications).toContainEqual([
        "eq",
        "status",
        "pending",
      ]);
    });

    it("treats an archived or unreadable session as waiting on nothing", async () => {
      const { client } = fakeClient(
        tables({
          sessions: [
            {
              id: S1,
              phase_status: "awaiting_review",
              archived_at: "2026-12-20T00:00:00.000Z",
              current_artifact_id: A1,
            },
          ],
          session_specification_clarifications: [],
          bot_messages: [],
        }),
      );
      const page = await readBotThread({
        supabase: client,
        botId: "b",
        window: { direction: "after", sequence: 4, sessionIds: [S1, S3] },
      });
      expect(page?.sessionStates).toEqual([
        { sessionId: S1, reviewArtifactId: null, pendingClarificationIds: [] },
        { sessionId: S3, reviewArtifactId: null, pendingClarificationIds: [] },
      ]);
    });

    it("skips notices older than a day", async () => {
      const { client, calls } = fakeClient(
        tables({ bot_messages: [notice(1, S1, "review_ready", "2026-01-01T00:00:00.000Z")] }),
      );
      const page = await readBotThread({
        supabase: client,
        botId: "b",
        window: { direction: "latest" },
      });
      expect(page?.sessionStates).toEqual([]);
      expect(calls.sessions).toBeUndefined();
    });

    it.each(["sessions", "session_specification_clarifications"])(
      "still reads the thread when %s cannot be read, without session state",
      async (table) => {
        const { client } = fakeClient(tables({ bot_messages: [notice(1, S1, "review_ready")] }), [
          table,
        ]);
        const page = await readBotThread({
          supabase: client,
          botId: "b",
          window: { direction: "latest" },
        });
        expect(page?.messages).toHaveLength(1);
        expect(page).not.toHaveProperty("sessionStates");
      },
    );
  });
});
