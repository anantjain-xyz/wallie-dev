// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VercelTargetPicker } from "@/features/settings/vercel-target-picker";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Any printable token of at least 8 characters, most of them shorter than Vercel's usual ones. */
const token = fc.oneof(
  { arbitrary: fc.stringMatching(/^[!-~]{8,19}$/), weight: 3 },
  { arbitrary: fc.stringMatching(/^[!-~]{20,64}$/), weight: 1 },
  { arbitrary: fc.stringMatching(/^vc[aprk]_[A-Za-z0-9]{4,60}$/), weight: 1 },
);

describe("Vercel token field", () => {
  // Fix: 0566fa3e (#1268)
  it("asks the server for the teams of every token of 8 or more characters, whatever its length or format, and shows the server's verdict", async () => {
    await fc.assert(
      fc.asyncProperty(
        token,
        fc.constantFrom("", " ", "\n"),
        fc.boolean(),
        async (value, padding, accepted) => {
          vi.useFakeTimers();
          const lookups: unknown[] = [];
          vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
            lookups.push(JSON.parse(String(init.body)));
            return accepted
              ? Response.json({
                  teams: [
                    { id: "team_1", name: "Acme" },
                    { id: "team_2", name: "Other" },
                  ],
                })
              : Response.json({ error: "Rejected." }, { status: 401 });
          });
          cleanup();
          const { container } = render(
            <VercelTargetPicker
              connection={null}
              disabled={false}
              isSaving={false}
              onSave={async () => null}
              workspaceId="workspace-1"
            />,
          );
          expect(container.textContent).not.toMatch(/Couldn’t load teams/);
          await act(async () => {
            fireEvent.change(screen.getByLabelText("Vercel token"), {
              target: { value: `${padding}${value}${padding}` },
            });
          });
          await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));

          expect(lookups).toEqual([{ token: value }]);
          expect(/Couldn’t load teams/.test(container.textContent!)).toBe(!accepted);
        },
      ),
      { numRuns: 30 },
    );
  });
});
