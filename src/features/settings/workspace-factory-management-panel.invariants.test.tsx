// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { FactoryManagementMember } from "@/features/settings/workspace-factory-management";
import {
  FactoryDetailsPanel,
  FactoryMembersPanel,
} from "@/features/settings/workspace-factory-management-panel";

// A page refresh that never lands: React keeps the transition that started it pending.
const refresh = vi.fn(() => new Promise<void>(() => undefined));
const router = { refresh, replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

setUpOverlayDom();
afterEach(() => {
  cleanup();
  refresh.mockClear();
  vi.unstubAllGlobals();
});

const factory: FactorySelectionOption = {
  canManage: true,
  id: "11111111-1111-4111-8111-111111111111",
  isDefault: false,
  name: "payments",
  slug: "payments",
  status: "active",
};

/** Answers a rename, slug or access request the way the API does once it is saved. */
async function api(url: string, init: RequestInit) {
  const body = JSON.parse(String(init.body)) as {
    memberId?: string;
    name?: string;
    role?: string;
    slug?: string;
  };
  if (url.endsWith("/members")) {
    return Response.json({
      membership: {
        factory_id: factory.id,
        member_id: body.memberId,
        revoked_at: init.method === "DELETE" ? "2026-07-17T12:00:00Z" : null,
        role: body.role ?? "member",
      },
    });
  }
  return Response.json({ factory: { ...factory, ...body, is_default: false } });
}

describe("factory management saves", () => {
  // Fix: fc422897 (#1142)
  it("a confirmed name or slug shows and can be edited again while the page refresh is still running, until a new server value replaces it", async () => {
    const value = fc.constantFrom("payments", "billing", "invoices", "ops");
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("name" as const, "slug" as const),
        value.filter((first) => first !== factory.name),
        fc.array(fc.record({ from: fc.constantFrom("save", "server"), value }), { maxLength: 5 }),
        async (field, first, rest) => {
          vi.stubGlobal("fetch", api);
          const page = (saved: string) => (
            <OverlayProvider>
              <FactoryDetailsPanel
                factory={{ ...factory, [field]: saved }}
                workspaceId="ws"
                workspaceSlug="acme"
              />
            </OverlayProvider>
          );
          cleanup();
          const { rerender } = render(page(factory.name));
          const input = screen.getByRole<HTMLInputElement>("textbox", {
            name: field === "name" ? "Display name" : "Factory slug",
          });
          const save = screen.getByRole<HTMLButtonElement>("button", { name: `Save ${field}` });
          let server = factory.name;
          let shown = server;
          for (const step of [{ from: "save", value: first }, ...rest]) {
            if (step.from === "save") {
              fireEvent.change(input, { target: { value: step.value } });
              await act(async () => void fireEvent.submit(input.form!));
              shown = step.value;
            } else {
              await act(async () => rerender(page(step.value)));
              if (step.value !== server) shown = step.value;
              server = step.value;
            }
            expect(input.value).toBe(shown);
            expect(input.readOnly).toBe(false);
            expect(save.disabled).toBe(false);
          }
          expect(refresh).toHaveBeenCalled();
        },
      ),
      { numRuns: 25 },
    );
  });

  // Fix: fc422897 (#1142)
  it("a confirmed access grant, role change or removal, for any member, shows in the list and unlocks the form while the page refresh is still running", async () => {
    const members = ["Riley Park", "Sam Lee", "Alex Reed"].map(
      (label, index): FactoryManagementMember => ({
        factoryRole: index === 0 ? "manager" : null,
        id: `22222222-2222-4222-8222-22222222222${index}`,
        label,
        workspaceRole: "member",
      }),
    );
    const roles = [null, "member", "manager"] as const;
    const changes = roles.flatMap((from) =>
      roles.filter((to) => to !== from).map((to) => ({ from, to })),
    );
    const name = { manager: "Manager", member: "Member" };
    for (const [index, { from, to }] of changes.entries()) {
      const member = members[1 + (index % 2)];
      const label = `${member.label}: ${from} to ${to}`;
      vi.stubGlobal("fetch", api);
      const user = userEvent.setup({ delay: null });
      cleanup();
      render(
        <OverlayProvider>
          <FactoryMembersPanel
            factory={factory}
            members={members.map((row) =>
              row.id === member.id ? { ...row, factoryRole: from } : row,
            )}
            workspaceId="ws"
          />
        </OverlayProvider>,
      );
      const combobox = screen.getByRole<HTMLInputElement>("combobox", {
        name: "Workspace member",
      });
      if (to) {
        await user.click(combobox);
        await user.click(await screen.findByRole("option", { name: member.label }));
        const role = screen.getByRole("combobox", { name: "Factory role" });
        if (role.textContent !== name[to]) {
          await user.click(role);
          await user.click(await screen.findByRole("option", { name: name[to] }));
        }
        await user.click(screen.getByRole("button", { name: from ? "Save role" : "Grant access" }));
      } else {
        await user.click(
          screen.getByRole("button", { name: `Remove factory access for ${member.label}` }),
        );
        const dialog = await screen.findByRole("alertdialog");
        await user.click(within(dialog).getByRole("button", { name: "Remove factory access" }));
      }
      await act(async () => {});

      expect(refresh, label).toHaveBeenCalled();
      const rows = [...screen.getByText("Riley Park").closest("ul")!.children];
      const row = rows.find((item) => within(item as HTMLElement).queryByText(member.label));
      const shown = row ? /Manager|Member/.exec(row.textContent!)?.[0] : null;
      expect(shown, label).toBe(to && name[to]);
      expect(combobox.disabled, label).toBe(false);
      refresh.mockClear();
    }
  });
});
