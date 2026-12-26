// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import {
  RegisterOAuthClient,
  RevokeOAuthAccess,
} from "@/features/factory-governance/governance-oauth-actions";

import { ArchivedRetentionActions } from "@/features/sessions/detail/archived-retention-actions";

import { DangerZoneSection } from "./danger-zone-section";
import { LeaveWorkspaceSection } from "./leave-workspace-section";
import { MaintenancePanel } from "./maintenance-panel";
import { WorkspaceAvatarSection } from "./workspace-avatar-section";
import {
  FactoryDetailsPanel,
  FactoryMembersPanel,
  WorkspaceFactoryManagementPanel,
} from "./workspace-factory-management-panel";
import { WorkspaceMembersSection } from "./workspace-members-section";

const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const id = (slot: number) => `61900000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const factory: FactorySelectionOption = {
  id: id(1),
  canManage: true,
  isDefault: false,
  name: "Payments",
  slug: "payments",
  status: "active",
};
const scopes = { workspaceId: id(2), workspaceName: "Acme", workspaceSlug: "acme" };
const details = (status: "active" | "archived" = "active") =>
  status === "active" ? (
    <FactoryDetailsPanel factory={factory} workspaceId={id(2)} workspaceSlug="acme" />
  ) : (
    <WorkspaceFactoryManagementPanel
      factory={{ ...factory, status }}
      members={[]}
      workspaceId={id(2)}
      workspaceSlug="acme"
    />
  );

const press = (name: string, scope = within(document.body)) =>
  act(async () => void fireEvent.click(scope.getByRole("button", { name })));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
/** Opens a confirmation dialog, unless it is still open, and confirms it. */
const confirmed =
  (open: string, confirm = open) =>
  async () => {
    if (!screen.queryByRole("alertdialog")) await press(open);
    const dialog = within(screen.getByRole("alertdialog"));
    const typed = dialog.queryByRole("textbox");
    if (typed) fireEvent.change(typed, { target: { value: "Acme" } });
    await press(confirm, dialog);
  };
const renamed = (label: string, value: string, save: string) => async () => {
  type(label, value);
  const button = screen.queryByRole("button", { name: save });
  if (button) await act(async () => void fireEvent.click(button));
};

type Write = {
  ui: ReactNode;
  send: () => Promise<void>;
  /** Success answers that prove nothing happened, besides the ones any write can get. */
  wrongReceipts: unknown[];
  /** The form takes no second try until it is reloaded. */
  locks?: true;
};
const writes: Record<string, Write> = {
  "OAuth client registration": {
    ui: (
      <RegisterOAuthClient
        options={[
          {
            id: id(1),
            name: "Payments",
            choices: [{ id: id(3), label: "Release grant", scopes: ["sessions:read"], version: 1 }],
          },
        ]}
        workspaceId={id(2)}
      />
    ),
    send: async () => {
      type("Client name", "Release client");
      type("Redirect URIs", "https://client.example.test/callback");
      const grant = screen.getByRole("combobox", { name: "Payments execution grant" });
      if (!grant.textContent?.includes("Release grant")) {
        await act(async () => void fireEvent.click(grant));
        await act(
          async () => void fireEvent.click(screen.getByRole("option", { name: "Release grant" })),
        );
      }
      const permission = screen
        .getAllByRole<HTMLInputElement>("checkbox")
        .find((box) => !box.matches(":disabled"))!;
      if (!permission.checked) await act(async () => void fireEvent.click(permission));
      await act(async () => void fireEvent.submit(permission.closest("form")!));
    },
    wrongReceipts: [{ client: null }, { client: { id: "" } }],
    locks: true,
  },
  "OAuth registration revocation": {
    ui: (
      <RevokeOAuthAccess
        command={{ action: "revoke-client", clientId: id(4) }}
        name="Desk"
        workspaceId={id(2)}
      />
    ),
    send: confirmed("Revoke registration for Desk", "Revoke registration"),
    wrongReceipts: [{ revoked: false }],
  },
  "OAuth app disconnection": {
    ui: (
      <RevokeOAuthAccess
        command={{ action: "revoke-grant", grantId: id(4) }}
        name="Desk"
        workspaceId={id(2)}
      />
    ),
    send: confirmed("Disconnect app Desk", "Disconnect app"),
    wrongReceipts: [{ revoked: false }],
  },
  "factory rename": {
    ui: details(),
    send: renamed("Display name", "Ledger", "Save name"),
    wrongReceipts: [{ factory: { id: id(1), is_default: false, status: "active", name: "Other" } }],
    locks: true,
  },
  "factory slug change": {
    ui: details(),
    send: renamed("Factory slug", "ledger", "Save slug"),
    wrongReceipts: [{ factory: { id: id(1), is_default: false, status: "active", slug: "other" } }],
    locks: true,
  },
  "factory archive": {
    ui: details(),
    send: confirmed("Archive factory"),
    wrongReceipts: [{ factory: { id: id(1), is_default: false, status: "active" } }],
  },
  "factory restore": {
    ui: details("archived"),
    send: confirmed("Restore factory"),
    wrongReceipts: [{ factory: { id: id(1), is_default: false, status: "archived" } }],
  },
  "factory access removal": {
    ui: (
      <FactoryMembersPanel
        factory={factory}
        members={[{ id: id(5), factoryRole: "member", label: "Sam Lee", workspaceRole: "member" }]}
        workspaceId={id(2)}
      />
    ),
    send: confirmed("Remove factory access for Sam Lee", "Remove factory access"),
    wrongReceipts: [{ membership: { factory_id: id(1), member_id: id(5), revoked_at: null } }],
  },
  "workspace rename": {
    ui: (
      <WorkspaceAvatarSection
        canManage
        setFlashMessage={() => undefined}
        workspace={{ avatarPath: null, avatarUrl: null, id: id(2), name: "Acme", slug: "acme" }}
      />
    ),
    send: async () => {
      if (!screen.queryByRole("textbox")) await press("Edit workspace name");
      type("Workspace name", "Ledger");
      await press("Save workspace name");
    },
    wrongReceipts: [{ id: id(2), name: null }],
  },
  "workspace member removal": {
    ui: (
      <WorkspaceMembersSection
        canManage
        currentMemberId={id(6)}
        workspaceId={id(2)}
        workspaceMembers={[
          { avatarUrl: null, email: null, fullName: "Sam Lee", id: id(5), role: "member" },
        ]}
      />
    ),
    send: async () => {
      if (!screen.queryByRole("alertdialog")) await press("Actions for Sam Lee");
      await confirmed("Remove Sam Lee from the workspace", "Remove member")();
    },
    wrongReceipts: [{ member: null }],
  },
  "retained content erasure": {
    ui: (
      <ArchivedRetentionActions
        initialStatus={{ archivedAt: "2026-11-19T17:00:00Z", canErase: true, erasedAt: null }}
        sessionId={id(7)}
      >
        {null}
      </ArchivedRetentionActions>
    ),
    send: confirmed("Erase retained content"),
    wrongReceipts: [{ archivedAt: null, canErase: false }],
  },
  maintenance: {
    ui: <MaintenancePanel {...scopes} />,
    send: () => press("Run maintenance"),
    wrongReceipts: [{ cleanup: null }],
  },
  "workspace deletion": {
    ui: <DangerZoneSection canDelete {...scopes} />,
    send: confirmed("Delete workspace"),
    wrongReceipts: [{ deleted: false }, { deleted: true }, { deleted: "yes", redirectTo: "/" }],
  },
  "leaving a workspace": {
    ui: <LeaveWorkspaceSection isOwner={false} {...scopes} />,
    send: confirmed("Leave workspace"),
    wrongReceipts: [{ redirectTo: "" }],
  },
};

const errors = () => [
  ...new Set(
    screen
      .queryAllByRole("alert")
      .map((alert) => alert.textContent ?? "")
      .filter(Boolean),
  ),
];
const unconfirmed = [expect.stringMatching(/^Couldn’t confirm/)];

beforeEach(() => {
  router.refresh.mockReset();
  router.replace.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("administrative writes", () => {
  // Fix: 7781c717 (#926)
  it.each(Object.keys(writes))(
    "say the outcome of %s is unconfirmed after a lost or malformed answer, but not after a 401, 403 or 404",
    async (name) => {
      const { locks, send, ui, wrongReceipts } = writes[name];
      const lost = fc.oneof(
        fc.constant(null),
        // A proxy or a crashed route: an error page or the route's own text.
        fc.record({
          status: fc.constantFrom(500, 502, 503, 504),
          body: fc.constantFrom("<h1>Bad gateway</h1>", "", '{"error":"Could not save."}'),
        }),
        fc.record({
          status: fc.constant(200),
          body: fc.constantFrom(
            ...["", "<h1>Signed in</h1>", "null", "{}"],
            ...wrongReceipts.map((receipt) => JSON.stringify(receipt)),
          ),
        }),
      );
      const refusal = (status: number) => ({ status, body: '{"error":"You can’t do that."}' });
      const refused = fc.constantFrom(401, 403, 404).map(refusal);
      await fc.assert(
        fc.asyncProperty(fc.oneof({ arbitrary: lost, weight: 6 }, refused), async (answer) => {
          let sent = 0;
          vi.stubGlobal("fetch", async () => {
            sent += 1;
            if (!answer) throw new TypeError("Failed to fetch");
            return new Response(answer.body, { status: answer.status });
          });
          render(<OverlayProvider>{ui}</OverlayProvider>);
          try {
            await send();
            expect(sent).toBe(1);
            expect(router.refresh).not.toHaveBeenCalled();
            expect(router.replace).not.toHaveBeenCalled();
            if (answer && answer.status >= 400 && answer.status < 500) {
              expect(errors()).not.toEqual(unconfirmed);
              expect(errors()).toHaveLength(1);
              return;
            }
            expect(errors()).toEqual(unconfirmed);
            if (!locks) return;
            await send();
            expect(sent).toBe(1);
          } finally {
            cleanup();
          }
        }),
        {
          numRuns: 12,
          examples: [
            [null],
            [refusal(403)],
            [{ status: 200, body: "{}" }],
            [{ status: 503, body: '{"error":"Could not save."}' }],
          ] as [{ status: number; body: string } | null][],
        },
      );
    },
  );
});
