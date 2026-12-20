import { describe, expect, it } from "vitest";

import {
  workspaceBotDetailPath,
  BOT_LIMITS,
  BOT_NAME_MAX_CHARACTERS,
  botManagementErrorFromDatabase,
  botManagementErrorFromResponse,
  botManagementInputFailure,
  botNameProblem,
  botUnreadTotal,
  normalizeBotName,
  parseBotSummaryRows,
} from "./bot-management-contracts";

const row = {
  bot_id: "b0760000-0000-4000-8000-000000000701",
  name: "Wallie",
  is_default: true,
  status: "active",
  unread: 2,
  last_read_sequence: 1,
  last_message_sequence: 3,
  last_activity_at: null,
  created_at: "2026-12-20T10:00:00.000Z",
};

describe("bot management contracts", () => {
  it("pins the caps internal.bot_limits() enforces", () => {
    expect(BOT_LIMITS).toEqual({ activePerMember: 10, totalPerMember: 50 });
    expect(BOT_NAME_MAX_CHARACTERS).toBe(80);
  });

  it("judges names as the RPCs do, after trimming", () => {
    expect(normalizeBotName("\u00a0 Release manager\t\n")).toBe("Release manager");
    expect(botNameProblem("Release manager")).toBeNull();
    expect(botNameProblem(" \u3000 ")).toBe("empty");
    expect(botNameProblem("é".repeat(80))).toBeNull();
    expect(botNameProblem("é".repeat(81))).toBe("too_long");
    expect(botNameProblem("Two\nlines")).toBe("control_characters");
    expect(botNameProblem("Tab\there")).toBe("control_characters");
    expect(botNameProblem("C1\u0085")).toBe("control_characters");
    expect(botNameProblem("Zero\u200bwidth")).toBe("invisible_characters");
    expect(botNameProblem("Flip\u202ename")).toBe("invisible_characters");
  });

  it("reads list_my_bots rows, and nothing from a malformed list", () => {
    expect(parseBotSummaryRows([row])).toEqual([
      {
        id: row.bot_id,
        name: "Wallie",
        isDefault: true,
        status: "active",
        unread: 2,
        lastActivityAt: null,
        job: "",
        look: "classic",
        color: "indigo",
        preview: null,
        hasActiveTurn: false,
      },
    ]);
    expect(parseBotSummaryRows([])).toEqual([]);
    expect(parseBotSummaryRows(null)).toBeNull();
    expect(parseBotSummaryRows([row, { ...row, status: "deleted" }])).toBeNull();
    expect(parseBotSummaryRows([{ ...row, unread: 1.5 }])).toBeNull();
    expect(parseBotSummaryRows([{ ...row, bot_id: "nope" }])).toBeNull();
    expect(parseBotSummaryRows([{ ...row, last_activity_at: "yesterday" }])).toBeNull();
  });

  it("reads each bot's job, look, colour, preview and activity", () => {
    const profile = {
      ...row,
      job: "Find prior art.\nSummarise it.",
      look: "scout",
      color: "teal",
      preview_text: "Which sessions touched the importer?",
      preview_author: "user",
      has_active_turn: true,
    };
    expect(parseBotSummaryRows([profile])?.[0]).toMatchObject({
      job: "Find prior art.\nSummarise it.",
      look: "scout",
      color: "teal",
      preview: { text: "Which sessions touched the importer?", author: "user" },
      hasActiveTurn: true,
    });
    expect(
      parseBotSummaryRows([{ ...profile, preview_text: "Done.", preview_author: "bot" }])?.[0]
        ?.preview,
    ).toEqual({ text: "Done.", author: "bot" });
    expect(
      parseBotSummaryRows([{ ...profile, preview_text: null, preview_author: null }])?.[0]?.preview,
    ).toBeNull();
    // A key a newer database added reads as the default rather than failing the list.
    expect(parseBotSummaryRows([{ ...profile, look: "robot", color: "red" }])?.[0]).toMatchObject({
      look: "classic",
      color: "indigo",
    });
    expect(parseBotSummaryRows([{ ...profile, preview_author: "system" }])).toBeNull();
    expect(parseBotSummaryRows([{ ...profile, preview_author: null }])).toBeNull();
    expect(parseBotSummaryRows([{ ...profile, preview_text: null }])).toBeNull();
    expect(parseBotSummaryRows([{ ...profile, job: null }])).toBeNull();
    expect(parseBotSummaryRows([{ ...profile, has_active_turn: "yes" }])).toBeNull();
  });

  it("sums unread over active bots only", () => {
    expect(
      botUnreadTotal([
        { status: "active", unread: 2 },
        { status: "active", unread: 99 },
        { status: "archived", unread: 5 },
      ]),
    ).toBe(101);
  });

  it("maps SQLSTATEs and details to route codes", () => {
    expect(
      botManagementErrorFromDatabase({ code: "22023", details: "empty" }, "invalid_instructions"),
    ).toBe("invalid_name");
    expect(botManagementErrorFromDatabase({ code: "22023" }, "invalid_instructions")).toBe(
      "invalid_instructions",
    );
    expect(
      botManagementErrorFromDatabase({ code: "PT429", details: "total_limit" }, "invalid_name"),
    ).toBe("total_limit_reached");
    expect(botManagementErrorFromDatabase({ code: "PT429" }, "invalid_name")).toBe("limit_reached");
    expect(botManagementErrorFromDatabase(null, "invalid_name")).toBe("server");
    expect(
      botManagementErrorFromDatabase(
        { code: "22023", details: "too_long", hint: "job" },
        "invalid_instructions",
      ),
    ).toBe("invalid_job");
    expect(
      botManagementErrorFromDatabase(
        { code: "22023", details: "unknown", hint: "look" },
        "invalid_name",
      ),
    ).toBe("invalid_look");
    expect(
      botManagementErrorFromDatabase(
        { code: "22023", details: "unknown", hint: "color" },
        "invalid_name",
      ),
    ).toBe("invalid_color");
    expect(botManagementErrorFromDatabase({ code: "22023" }, "invalid_request")).toBe(
      "invalid_request",
    );
  });

  it("maps schema failures to the field's code", () => {
    expect(botManagementInputFailure([{ path: ["name"], code: "too_big" }])).toBe("invalid_name");
    expect(botManagementInputFailure([{ path: ["job"], code: "too_big" }])).toBe("invalid_job");
    expect(botManagementInputFailure([{ path: ["look"], code: "invalid_enum_value" }])).toBe(
      "invalid_look",
    );
    expect(botManagementInputFailure([{ path: ["color"], code: "invalid_enum_value" }])).toBe(
      "invalid_color",
    );
    expect(botManagementInputFailure([{ path: ["look"], code: "invalid_type" }])).toBe(
      "invalid_request",
    );
    expect(botManagementInputFailure([{ path: [], code: "custom" }])).toBe("invalid_request");
  });

  it("reads route failures on the client", () => {
    expect(botManagementErrorFromResponse(409, { code: "name_taken" })).toBe("name_taken");
    expect(botManagementErrorFromResponse(429, null)).toBe("rate_limited");
    expect(botManagementErrorFromResponse(404, { code: "surprise" })).toBe("not_found");
    expect(botManagementErrorFromResponse(401, null)).toBe("unauthenticated");
    expect(botManagementErrorFromResponse(502, "nope")).toBe("server");
  });
});

describe("workspaceBotDetailPath", () => {
  it("keeps the default bot at /wallie and puts other bots under it", () => {
    expect(workspaceBotDetailPath("acme", null)).toBe("/w/acme/wallie");
    expect(workspaceBotDetailPath("acme", "00000000-0000-4000-8000-000000000002")).toBe(
      "/w/acme/wallie/00000000-0000-4000-8000-000000000002",
    );
  });
});
