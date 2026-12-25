// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ShellHeader } from "@/components/app-shell/shell-header";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { mapOnboardingResumeState } from "@/features/onboarding/flow";
import { loadPipelineDashboardData } from "@/features/pipeline/data";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";
import { loadSessionListPageData } from "@/features/sessions/list/data";
import { SessionsPage } from "@/features/sessions/list/sessions-page";
import { isWorkspaceOperator } from "@/features/workspaces/authenticated-context";
import { WORKSPACE_ONBOARDING_STATUSES } from "@/lib/onboarding/contracts";
import { Constants } from "@/lib/supabase/database.types";

const server = vi.hoisted(() => ({ context: {} as Record<string, unknown> }));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/workspaces/authenticated-context", async (importActual) => ({
  ...(await importActual<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: async () => server.context,
}));
vi.mock("@/features/workspaces/workspace-layout-data", () => ({
  loadWorkspaceLayoutContext: async () => server.context,
}));

setUpOverlayDom();

const workspace = { id: "workspace-1", name: "Acme", slug: "acme" };
/** A workspace without an onboarding row has not started its setup. */
const statuses = ["missing" as const, ...WORKSPACE_ONBOARDING_STATUSES];
const viewers = Constants.public.Enums.member_role.flatMap((role) =>
  [true, false].map((is_active) => ({
    id: "member-1",
    is_active,
    kind: role === "agent" ? ("system" as const) : ("human" as const),
    role,
  })),
);

/** The setup action shown on the page, by its accessible name. */
function setupAction(page: ReactNode) {
  cleanup();
  const { container } = render(<OverlayProvider>{page}</OverlayProvider>);
  const links = [...container.querySelectorAll('a[href="/w/acme/onboarding"]')];
  return links.map((link) => link.getAttribute("aria-label") ?? link.textContent);
}

describe("the setup action of a workspace without sessions", () => {
  // Fix: c94c84ef (#1236)
  it.each(statuses)(
    "is the same on the board, in the sessions list and in the header, and only owners and admins resume setup, while setup is %s",
    async (status) => {
      for (const currentMember of viewers) {
        const row = status === "missing" ? null : { current_step: "github" as const, status };
        const onboarding = mapOnboardingResumeState(row);
        const query = {
          eq: () => query,
          limit: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: row, error: null }),
          not: () => query,
          select: () => query,
        };
        server.context = {
          currentMember,
          onboarding,
          supabase: { from: () => query },
          workspace,
        };
        const operates = currentMember.is_active && ["owner", "admin"].includes(currentMember.role);
        const expected = status === "completed" ? [] : [operates ? "Resume setup" : "View setup"];

        const board = await loadPipelineDashboardData("acme", []);
        const list = await loadSessionListPageData("acme", {}, []);
        const shown = {
          board: setupAction(<PipelinePageClient enableRealtime={false} initialData={board} />),
          header: setupAction(
            <ShellHeader
              canManageFactoryDefinition={isWorkspaceOperator(currentMember)}
              factories={[]}
              onboarding={onboarding}
              viewerAvatarUrl={null}
              viewerEmail={null}
              viewerId="user-1"
              workspace={workspace}
              workspaceAvatarUrl={null}
            />,
          ),
          list: setupAction(<SessionsPage initialData={list} />),
        };
        expect(shown, JSON.stringify(currentMember)).toEqual({
          board: expected,
          header: expected,
          list: expected,
        });
      }
    },
  );
});
