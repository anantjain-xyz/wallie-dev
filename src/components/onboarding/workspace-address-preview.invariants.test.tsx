// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceOnboardingForm } from "./workspace-onboarding-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const typed = [
  { name: "Wallie", slug: "wallie" },
  { name: "Wallie!", slug: "wallie" },
  { name: "Acme", slug: "acme" },
  { name: "Acme Labs", slug: "acme-labs" },
];
const steps = fc.array(
  fc.record({
    entry: fc.constantFrom(...typed),
    wait: fc.constantFrom(0, 100, 299, 300, 450, 900),
  }),
  { minLength: 1, maxLength: 6 },
);
const replies = fc.array(fc.record({ delay: fc.nat({ max: 1200 }), fails: fc.boolean() }), {
  minLength: 6,
  maxLength: 6,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the workspace address preview", () => {
  // Fix: ad54f2a7 (#1251)
  it("shows the address the server will give the typed name, however late or out of order replies come", async () => {
    await fc.assert(
      fc.asyncProperty(
        steps,
        replies,
        fc.uniqueArray(fc.nat({ max: 2 })),
        async (typing, plan, takenIndexes) => {
          cleanup();
          const taken = takenIndexes.map((index) => ["wallie", "acme", "acme-labs"][index]);
          const allocated = (slug: string) => (taken.includes(slug) ? `${slug}-1` : slug);
          let requests = 0;
          let lastFailed = false;
          vi.stubGlobal("fetch", async (url: string) => {
            const requested = new URL(url, "https://wallie.test").searchParams.get("slug") ?? "";
            const reply = plan[requests++ % plan.length];
            lastFailed = reply.fails;
            // The reply still arrives after an abort, as one already on its way would.
            await new Promise((resolve) => setTimeout(resolve, reply.delay));
            return reply.fails
              ? Response.json({ error: "unavailable" }, { status: 500 })
              : Response.json({ requested, resolved: allocated(requested) });
          });
          render(<WorkspaceOnboardingForm appHost="wallie.dev" />);
          const shown = () => screen.getByText(/^wallie\.dev\/w\/[a-z0-9-]+$/).textContent ?? "";
          const input = screen.getByRole("textbox", { name: "Workspace name" });

          for (const { entry, wait } of typing) {
            fireEvent.change(input, { target: { value: entry.name } });
            const possible = [entry.slug, allocated(entry.slug)].map(
              (slug) => `wallie.dev/w/${slug}`,
            );
            expect(possible).toContain(shown());
            await act(() => vi.advanceTimersByTimeAsync(wait));
            expect(possible).toContain(shown());
          }
          await act(() => vi.advanceTimersByTimeAsync(2000));
          const { slug } = typing[typing.length - 1].entry;
          if (!lastFailed) expect(shown()).toBe(`wallie.dev/w/${allocated(slug)}`);
          const note = `wallie.dev/w/${slug} is taken.`;
          expect(screen.queryByText(note) !== null).toBe(shown() !== `wallie.dev/w/${slug}`);
        },
      ),
      { numRuns: 25 },
    );
  });
});
