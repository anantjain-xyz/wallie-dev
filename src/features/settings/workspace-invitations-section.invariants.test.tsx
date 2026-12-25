// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { ignorePasswordManagers } from "@/components/ui/password-manager";
import { WorkspaceInvitationsSection } from "@/features/settings/workspace-invitations-section";
import type { WorkspaceInvitation } from "@/lib/workspace-invitations/contracts";

setUpOverlayDom();
afterEach(() => vi.useRealTimers());

const DAY = 24 * 60 * 60 * 1000;

function invitation(index: number, expiresAt: number): WorkspaceInvitation {
  const createdAt = new Date(expiresAt - 7 * DAY).toISOString();
  return {
    acceptedAt: null,
    acceptedByMemberId: null,
    createdAt,
    email: `person-${index}@example.com`,
    expiresAt: new Date(expiresAt).toISOString(),
    fullName: null,
    id: `invitation-${index}`,
    invitedByMemberId: null,
    lastSentAt: createdAt,
    revokedAt: null,
    role: "member",
    status: "pending",
    updatedAt: createdAt,
    workspaceId: "workspace-1",
  };
}

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll("li")].map((row) =>
    ["Expired", "Pending"].filter((label) =>
      [...row.querySelectorAll("*")].some(
        (node) => !node.children.length && node.textContent === label,
      ),
    ),
  );

describe("workspace invitation rows", () => {
  // Fix: e34b082c (#837)
  it("reads Expired from the moment an invitation's expiry is reached and Pending before it, at first render and as time passes", async () => {
    const offset = fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({ max: 7 * DAY, min: -7 * DAY }));
    await fc.assert(
      fc.asyncProperty(
        fc.date({
          max: new Date("2030-01-01T00:00:00Z"),
          min: new Date("2026-01-01T00:00:00Z"),
          noInvalidDate: true,
        }),
        fc.array(offset, { maxLength: 5, minLength: 1 }),
        fc.array(fc.integer({ max: 3 * DAY, min: 1 }), { maxLength: 3 }),
        async (server, offsets, waits) => {
          // The browser's clock is wrong on purpose: only the server's time counts.
          vi.useFakeTimers({ now: 0 });
          const asOf = server.getTime();
          cleanup();
          const { container } = render(
            <OverlayProvider>
              <WorkspaceInvitationsSection
                snapshot={{
                  asOf,
                  invitations: offsets.map((value, index) => invitation(index, asOf + value)),
                }}
                workspaceId="workspace-1"
              />
            </OverlayProvider>,
          );
          const expected = (elapsed: number) =>
            offsets.map((value) => [value <= elapsed ? "Expired" : "Pending"]);

          expect(labels(container)).toEqual(expected(0));
          let elapsed = 0;
          for (const wait of waits) {
            const end = elapsed + wait;
            // Stop at each expiry on the way so that React renders between two timers.
            const stops = offsets.filter((value) => value > elapsed && value < end);
            for (const stop of [...stops.sort((a, b) => a - b), end]) {
              const step = stop - elapsed;
              await act(async () => void (await vi.advanceTimersByTimeAsync(step)));
              elapsed = stop;
            }
            expect(labels(container)).toEqual(expected(elapsed));
          }
        },
      ),
      { examples: [[new Date("2026-12-24T00:00:00Z"), [-1, 0, 1], [1]]], numRuns: 20 },
    );
  });
});

describe("invite form", () => {
  it("offers no autofill, because it asks for another person's name and email", async () => {
    render(
      <OverlayProvider>
        <WorkspaceInvitationsSection
          snapshot={{ asOf: 0, invitations: [] }}
          workspaceId="workspace-1"
        />
      </OverlayProvider>,
    );
    await act(async () => screen.getByRole("button", { name: "Invite member" }).click());
    for (const name of ["Name", "Email"]) {
      const { attributes } = screen.getByRole("textbox", { name });
      expect(
        Object.fromEntries([...attributes].map((attribute) => [attribute.name, attribute.value])),
      ).toMatchObject({ autocomplete: "off", ...ignorePasswordManagers });
    }
  });
});
