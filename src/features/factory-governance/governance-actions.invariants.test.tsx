// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { CreateServicePrincipal } from "./governance-actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const scope = {
  factoryId: "60900000-0000-4000-8000-000000000001",
  workspaceId: "60900000-0000-4000-8000-000000000002",
  workspaceSlug: "example",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CreateServicePrincipal", () => {
  // Fix: 1dc0e119 (#931)
  it("asks for another identifier only when the server says the identifier is taken, for every conflict", async () => {
    const text = fc.string({ maxLength: 20 });
    const conflict = fc.oneof(
      fc.constant({ code: "identifier_taken", error: "Could not create." }),
      fc.constant({ code: "factory_archived", error: "Could not create." }),
      fc.record({ error: text }),
      fc.record({ code: fc.constantFrom("IDENTIFIER_TAKEN", "conflict", ""), error: text }),
      fc.record({ code: text, error: text }),
      fc.record({ code: fc.constantFrom(null, 409, ["identifier_taken"]), error: text }),
      fc.constantFrom(null, "identifier_taken", ["identifier_taken"]),
    );
    // A proxy in front of the route can answer with a page instead of JSON.
    const notJson = fc.constantFrom("", "<h1>identifier_taken</h1>", "{");
    const answer = fc.oneof(
      { arbitrary: conflict.map((body) => ({ body, text: JSON.stringify(body) })), weight: 5 },
      { arbitrary: notJson.map((text) => ({ body: null, text })), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(answer, async ({ body, text }) => {
        const answers: Array<Promise<Response>> = [];
        vi.stubGlobal("fetch", () => {
          const answer = Promise.resolve(new Response(text, { status: 409 }));
          answers.push(answer);
          return answer;
        });
        render(
          <OverlayProvider>
            <CreateServicePrincipal factoryName="Release factory" scope={scope} />
          </OverlayProvider>,
        );
        try {
          fireEvent.click(screen.getByRole("button", { name: "New service principal" }));
          const dialog = within(screen.getByRole("dialog", { name: "New service principal" }));
          fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
            target: { value: "Release runner" },
          });
          await act(async () => {
            fireEvent.click(dialog.getByRole("button", { name: "Create service principal" }));
          });
          expect(answers).toHaveLength(1);

          const message = (await dialog.findByRole("alert")).textContent;
          const code = body && typeof body === "object" && "code" in body ? body.code : undefined;
          expect(/identifier is already in use/.test(message)).toBe(code === "identifier_taken");
          expect(/factory is archived/.test(message)).toBe(code === "factory_archived");
        } finally {
          cleanup();
        }
      }),
      { numRuns: 25 },
    );
  });
});
