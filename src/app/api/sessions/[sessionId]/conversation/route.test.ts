import { expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => ({ id: "user" }) }));
vi.mock("@/lib/sessions/conversation", async (importActual) => ({
  ...(await importActual<object>()),
  readSessionConversation: mocked.read,
}));

import { GET } from "./route";

it("gives repeated messages their own footnote ids", async () => {
  const message = { kind: "agent", bodyMarkdown: "Capped[^1]\n\n[^1]: Policy." };
  mocked.read.mockResolvedValue({
    messages: [
      { ...message, sequence: 1 },
      { ...message, sequence: 2 },
    ],
  });
  const response = await GET(new Request("http://localhost/"), {
    params: Promise.resolve({ sessionId: "11111111-1111-4111-8111-111111111111" }),
  });

  const { messages } = (await response.json()) as { messages: { bodyHtml: string }[] };
  const [first, second] = messages.map(({ bodyHtml }) =>
    [...bodyHtml.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id),
  );
  // The section heading's id labels the notes and is the same in every document.
  expect(first!.length).toBeGreaterThan(1);
  expect(first!.filter((id) => second!.includes(id) && !id!.endsWith("footnote-label"))).toEqual(
    [],
  );
});
