import { Children, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { DictationAvailabilityProvider } from "@/components/dictation/dictation-availability-context";

const mocked = vi.hoisted(() => ({
  AppShell: vi.fn(() => null),
  BotUnreadProvider: vi.fn(({ children }: { children: ReactNode }) => children),
  InboxFaviconBadge: vi.fn(() => null),
  InboxPendingProvider: vi.fn(({ children }: { children: ReactNode }) => children),
  loadWorkspaceFactoryOptions: vi.fn(),
  loadWorkspaceLayoutContext: vi.fn(),
  loadWorkspaceSwitcherOptions: vi.fn(),
}));

vi.mock("@/components/app-shell/app-shell", () => ({
  AppShell: mocked.AppShell,
}));

vi.mock("@/features/workspaces/workspace-layout-data", () => ({
  loadWorkspaceLayoutContext: mocked.loadWorkspaceLayoutContext,
}));

vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: mocked.loadWorkspaceFactoryOptions,
}));

vi.mock("@/components/app-shell/workspace-switcher-data", () => ({
  loadWorkspaceSwitcherOptions: mocked.loadWorkspaceSwitcherOptions,
}));

vi.mock("@/features/factory-inbox/inbox-pending-context", () => ({
  InboxPendingProvider: mocked.InboxPendingProvider,
}));

vi.mock("@/features/bots/bot-unread-context", () => ({
  BotUnreadProvider: mocked.BotUnreadProvider,
}));

vi.mock("@/features/factory-inbox/inbox-favicon-badge", () => ({
  InboxFaviconBadge: mocked.InboxFaviconBadge,
}));

import WorkspaceAppLayout from "./layout";

describe("workspace app route group layout", () => {
  it.each([
    {
      role: "owner",
      isDefault: true,
      status: "active",
      canManage: true,
      managesFactory: true,
    },
    {
      role: "member",
      isDefault: false,
      status: "active",
      canManage: false,
      managesFactory: false,
    },
    {
      role: "member",
      isDefault: false,
      status: "active",
      canManage: false,
      managesFactory: true,
    },
    {
      role: "admin",
      isDefault: true,
      status: "archived",
      canManage: true,
      managesFactory: true,
    },
  ])(
    "supplies active factory options and workspace capabilities for $role/$status",
    async ({ role, isDefault, status, canManage, managesFactory }) => {
      const workspace = { id: "workspace-1", name: "Northwind", slug: "northwind" };
      const onboarding = { currentStep: "repository", status: "in_progress" };
      const factories = [
        { id: "factory-1", name: "Northwind", isDefault, status, canManage: managesFactory },
      ];
      mocked.loadWorkspaceFactoryOptions.mockResolvedValue(factories);
      const workspaceOptions = [{ name: "Tailspin", slug: "tailspin" }];
      mocked.loadWorkspaceSwitcherOptions.mockResolvedValue(workspaceOptions);
      mocked.loadWorkspaceLayoutContext.mockResolvedValue({
        currentMember: { id: "member-1", kind: "human", is_active: true, role },
        onboarding,
        user: { email: "owner@example.com", id: "user-1" },
        viewerAvatarUrl: "https://cdn.example.com/owner.png",
        workspace,
        workspaceAvatarUrl: "https://cdn.example.com/avatar.png",
      });

      const provider = (await WorkspaceAppLayout({
        children: "app-page",
        params: Promise.resolve({ workspaceSlug: "northwind" }),
      })) as ReactElement<{
        children: ReactElement[];
        memberId: string;
        workspaceId: string;
      }>;

      expect(provider.type).toBe(mocked.InboxPendingProvider);
      expect(provider.props).toMatchObject({ memberId: "member-1", workspaceId: "workspace-1" });
      const [unread, badge] = Children.toArray(provider.props.children) as [
        ReactElement<{ children: ReactElement; memberId: string; workspaceId: string }>,
        ReactElement,
      ];
      expect(unread.type).toBe(mocked.BotUnreadProvider);
      expect(unread.props).toMatchObject({ memberId: "member-1", workspaceId: "workspace-1" });
      const dictation = unread.props.children as ReactElement<{
        children: ReactElement<{
          canManageFactoryDefinition: boolean;
          factories: typeof factories;
          children: string;
          onboarding: typeof onboarding;
          viewerAvatarUrl: string | null;
          viewerEmail: string;
          viewerId: string;
          workspace: typeof workspace;
          workspaceAvatarUrl: string | null;
          workspaceOptions: typeof workspaceOptions;
        }>;
        enabled: boolean;
        workspaceId: string;
      }>;
      expect(badge.type).toBe(mocked.InboxFaviconBadge);

      expect(dictation.type).toBe(DictationAvailabilityProvider);
      expect(dictation.props.workspaceId).toBe("workspace-1");
      expect(typeof dictation.props.enabled).toBe("boolean");

      const element = dictation.props.children;
      expect(element.type).toBe(mocked.AppShell);
      expect(element.props).toMatchObject({
        canManageFactoryDefinition: canManage,
        factories: status === "active" ? factories : [],
        children: "app-page",
        onboarding,
        viewerAvatarUrl: "https://cdn.example.com/owner.png",
        viewerEmail: "owner@example.com",
        viewerId: "user-1",
        workspace,
        workspaceAvatarUrl: "https://cdn.example.com/avatar.png",
        workspaceOptions,
      });
      expect(element.props).not.toHaveProperty("creationFactory");
    },
  );
});
