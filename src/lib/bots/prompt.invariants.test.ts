import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { BotTurnContext } from "./contracts";
import { buildBotMessages } from "./prompt";

const context: BotTurnContext = {
  bot_id: "6a700000-0000-4000-8000-000000000001",
  bot_name: "Wallie",
  bot_job: "",
  instructions_md: "",
  workspace_id: "6a700000-0000-4000-8000-000000000002",
  workspace_slug: "acme",
  workspace_name: "Acme",
  owner_member_id: "6a700000-0000-4000-8000-000000000003",
  owner_name: null,
  owner_role: "member",
  factories: [],
  encrypted_openrouter_api_key: "ciphertext",
  lease_expires_at: "2026-12-19T00:01:30.000Z",
  deadline_at: "2026-12-19T00:15:00.000Z",
  writes_allowed: false,
  notes: [],
};

/** The shape `workspaces_slug_format_check` allows. */
const slug = fc
  .array(fc.stringMatching(/^[a-z0-9]{1,12}$/), { minLength: 1, maxLength: 4 })
  .map((parts) => parts.join("-"));

describe("bot prompt invariants", () => {
  // Fix: cd899a7d (#1290)
  it("tells every turn, read-only or proposing, to link sessions relatively and shows a link of its own workspace", () => {
    fc.assert(
      fc.property(slug, fc.constantFrom(true, false), fc.boolean(), (workspace, writes, owner) => {
        const [system] = buildBotMessages(
          {
            ...context,
            workspace_slug: workspace,
            writes_allowed: writes,
            instructions_md: owner ? "Be brief." : "",
          },
          [{ role: "user", content: "What needs me?" }],
        );
        const text = system!.content as string;
        const facts = JSON.parse(
          text.split("\n").find((line) => line.startsWith('{"bot_name":')) ?? "{}",
        ) as Record<string, unknown>;

        expect(facts.session_link_example).toBe(`[#7](/w/${workspace}/sessions/7)`);
        expect(text).toMatch(/relative link that starts with \/w\/, and never add https:\/\//);
        // No example the model could copy leads anywhere but /w/.
        const targets = [...text.matchAll(/\]\(([^)]*)\)/g)].map((match) => match[1]!);
        expect(targets.filter((target) => !target.startsWith("/w/"))).toEqual([]);
      }),
    );
  });
});
