// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import type { WorkspaceMemberSummary } from "@/features/pipeline/editor-primitives";

import { WorkspaceMembersSection } from "./workspace-members-section";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const names = ["Alex Kim", "Sam Lee", null];
const member = fc.record({
  id: fc.nat(5).map((index) => `member-${index}`),
  fullName: fc.constantFrom("Alex Kim", ...names),
  hasEmail: fc.oneof({ weight: 4, arbitrary: fc.constant(true) }, fc.constant(false)),
  nameIsEmail: fc.oneof({ weight: 5, arbitrary: fc.constant(false) }, fc.constant(true)),
  role: fc.constantFrom("member" as const, "admin" as const, "owner" as const),
});
const members = fc.uniqueArray(member, { maxLength: 5, selector: ({ id }) => id }).map((rows) =>
  rows.map(({ hasEmail, nameIsEmail, ...row }): WorkspaceMemberSummary => {
    const email = hasEmail ? `${row.id}@example.com` : null;
    return {
      ...row,
      avatarUrl: null,
      email,
      fullName: nameIsEmail && email ? email : row.fullName,
    };
  }),
);
const nameOf = ({ email, fullName }: WorkspaceMemberSummary) =>
  fullName ?? email ?? "Unknown member";

function section(list: WorkspaceMemberSummary[]) {
  return (
    <PortalRootProvider>
      <WorkspaceMembersSection
        canManage
        currentMemberId="someone-else"
        workspaceId="workspace"
        workspaceMembers={list}
      />
    </PortalRootProvider>
  );
}

describe("workspace members", () => {
  it.each([
    ["the connection drops", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a proxy answers with a page", async () => new Response("<html>", { status: 502 })],
  ])("says a role change is unconfirmed when %s", async (_, answer) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    render(
      section([
        { id: "a", fullName: "Alex Kim", email: null, avatarUrl: null, role: "member" as const },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Actions for/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Change workspace role/ }));
    const dialog = within(screen.getByRole("dialog"));
    const user = userEvent.setup();
    await user.click(dialog.getByRole("combobox", { name: "Workspace role" }));
    await user.click(screen.getByRole("option", { name: /Admin/ }));
    await user.click(dialog.getByRole("button", { name: "Save role" }));
    expect(await dialog.findByText(/Couldn’t confirm the role was changed/)).toBeTruthy();
  });

  // Fix: e34b082c (#837)
  it("shows exactly the latest list the server sent, after any sequence of refreshes", () => {
    fc.assert(
      fc.property(fc.array(members, { minLength: 2, maxLength: 5 }), (lists) => {
        cleanup();
        const { rerender } = render(section(lists[0]!));
        for (const list of lists) {
          rerender(section(list));
          const rows = screen.queryAllByRole("listitem").map((row) => ({
            text: [...row.querySelectorAll("p")].map(({ textContent }) => textContent),
            role: /Owner|Admin|Member/.exec(row.children[1]?.textContent ?? "")?.[0].toLowerCase(),
          }));
          expect(rows).toEqual(
            list.map((row) => ({
              text: [nameOf(row), ...(row.email && row.email !== nameOf(row) ? [row.email] : [])],
              role: row.role,
            })),
          );
        }
      }),
      { numRuns: 25 },
    );
  });

  // Fix: e34b082c (#837)
  it.each([
    { dialog: "role change", role: "dialog", button: /^Change workspace role/ },
    { dialog: "removal", role: "alertdialog", button: /^Remove / },
  ])(
    "names the member and their email in the $dialog confirmation, so members who share a name differ",
    ({ role, button }) => {
      fc.assert(
        fc.property(members, (list) => {
          cleanup();
          render(section(list));
          const manageable = list.filter((row) => row.role !== "owner");
          const texts = manageable.map((row) => {
            const item = screen.getAllByRole("listitem")[list.indexOf(row)]!;
            fireEvent.click(within(item).getByRole("button", { name: /^Actions for/ }));
            fireEvent.click(within(item).getByRole("button", { name: button }));
            const dialog = screen.getByRole(role);
            const text = dialog.textContent ?? "";
            expect(text).toContain(nameOf(row));
            if (row.email) expect(text).toContain(row.email);
            fireEvent.click(within(dialog).getByRole("button", { name: /^(Cancel|Keep member)$/ }));
            return row.email ? [text] : [];
          });
          expect(new Set(texts.flat()).size).toBe(texts.flat().length);
        }),
        { numRuns: 15 },
      );
    },
  );
});
