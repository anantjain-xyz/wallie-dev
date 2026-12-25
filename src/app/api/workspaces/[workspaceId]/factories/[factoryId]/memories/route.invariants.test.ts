import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({ access: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));

import { POST } from "./route";

const id = (value: number) => `58200000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const [workspaceId, factoryId] = [id(1), id(2)];

type DatabaseError = { code: string; message: string };

// The texts the memory commands raise.
const ALREADY_PROPOSED = "This artifact already proposed factory memory.";
const REVISION_EXPIRED = "Pending factory memory is unavailable or expired.";
const EXPIRY_PASSED = "Factory memory expiry must be in the future.";

let databaseError: DatabaseError & { details: string | null; hint: string | null };

const expected = {
  expectedCurrentRevisionId: id(6),
  expectedPendingRevisionId: id(7),
  memoryId: id(5),
};
const commands = {
  correct: { action: "correct", body: "Use pnpm.", ...expected },
  forget: { action: "forget", ...expected },
  propose: { action: "propose", artifactId: id(4), artifactVersion: 1, title: "Package manager" },
  review: { action: "review", decision: "approve", ...expected },
};
type Action = keyof typeof commands;

async function send(action: Action, error: typeof databaseError) {
  databaseError = error;
  const response = await POST(
    new Request("http://localhost/memories", {
      body: JSON.stringify(commands[action]),
      headers: { "content-type": "application/json" },
      method: "POST",
    }),
    { params: Promise.resolve({ factoryId, workspaceId }) },
  );
  return { body: (await response.json()) as { error: string }, status: response.status };
}

beforeEach(() => {
  mocked.access.mockResolvedValue({
    context: {
      currentMember: { id: id(3), is_active: true, kind: "human", role: "owner" },
      supabase: createClient<Database>("http://memory.test", "fixture", {
        auth: { persistSession: false },
        global: {
          fetch: async (input) => {
            const { pathname } = new URL(input instanceof Request ? input.url : input);
            return pathname.startsWith("/rest/v1/rpc/")
              ? Response.json(databaseError, { status: 400 })
              : Response.json([{ id: factoryId }]);
          },
        },
      }),
      user: { id: id(8) },
      workspace: { id: workspaceId, name: "Acme", slug: "acme" },
    },
    ok: true,
  });
});

/** Every failure a command can have, by the recovery it needs. `text` is arbitrary database text. */
function failures(action: Action, text: string): Array<DatabaseError & { status: number }> {
  return [
    { code: "42501", message: text, status: 403 },
    { code: "P0011", message: text, status: 409 },
    { code: "P0002", message: text, status: 404 },
    { code: "XX000", message: text, status: 500 },
    action === "propose"
      ? { code: "PT409", message: ALREADY_PROPOSED, status: 409 }
      : { code: "PT409", message: text, status: 409 },
    ...(action === "review" ? [{ code: "PT409", message: REVISION_EXPIRED, status: 409 }] : []),
    ...(action === "propose" || action === "correct"
      ? [{ code: "22023", message: EXPIRY_PASSED, status: 422 }]
      : []),
  ];
}

describe("factory memory command failures", () => {
  // Fix: 9d9dd25e (#835)
  it.each(Object.keys(commands) as Action[])(
    "gives each failure of the %s command its own message and status, and never the database text",
    async (action) => {
      const databaseText = fc.string({ maxLength: 40 }).map((text) => `relation secret_${text}`);
      await fc.assert(
        fc.asyncProperty(databaseText, databaseText, async (text, details) => {
          const messages = new Set<string>();
          const cases = failures(action, text);
          for (const { code, message, status } of cases) {
            const response = await send(action, { code, details, hint: details, message });
            expect(response.status).toBe(status);
            expect(response.body.error).not.toContain("secret_");
            expect(response.body.error).not.toBe(message);
            messages.add(response.body.error);
          }
          expect(messages.size, [...messages].join("\n")).toBe(cases.length);
        }),
        { numRuns: 20 },
      );
    },
  );

  // Fix: 1dc0e119 (#931)
  it("says a proposal was already imported only for that conflict", async () => {
    const message = fc.oneof(
      fc.constantFrom(
        ALREADY_PROPOSED,
        REVISION_EXPIRED,
        "Repository access changed.",
        ALREADY_PROPOSED.toUpperCase(),
        `${ALREADY_PROPOSED} `,
      ),
      fc.string(),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant("PT409"),
          fc.constantFrom("23505", "P0011", "P0002", "40001"),
          fc.stringMatching(/^[0-9A-Z]{5}$/),
        ),
        message,
        async (code, text) => {
          const { body } = await send("propose", {
            code,
            details: null,
            hint: null,
            message: text,
          });
          expect(/already imported/.test(body.error)).toBe(
            code === "PT409" && text === ALREADY_PROPOSED,
          );
        },
      ),
      {
        examples: [
          ["PT409", ALREADY_PROPOSED],
          ["PT409", "Repository access changed."],
          ["23505", ALREADY_PROPOSED],
        ],
      },
    );
  });
});
