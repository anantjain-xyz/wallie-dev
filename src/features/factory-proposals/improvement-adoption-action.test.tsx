// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import {
  SESSION_REPOSITORIES_CHANGED_EVENT,
  type SessionRepositoriesChangedDetail,
} from "@/features/sessions/session-repository-cache-events";

import { ImprovementAdoptionAction } from "./improvement-adoption-action";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockReset();
});

it.each([
  { status: 200, announced: ["workspace"] },
  { status: 409, announced: [] },
])(
  "tells New session about the new definition once the adoption is saved: $status",
  async ({ status, announced }) => {
    const heard: string[] = [];
    const listen = (event: Event) =>
      heard.push((event as CustomEvent<SessionRepositoriesChangedDetail>).detail.workspaceId);
    window.addEventListener(SESSION_REPOSITORIES_CHANGED_EVENT, listen);
    vi.stubGlobal("fetch", async () =>
      Response.json(status === 200 ? {} : { error: "The release changed." }, { status }),
    );
    try {
      render(
        <ImprovementAdoptionAction
          command={{
            candidateDigest: "a".repeat(64),
            expectedActivationNumber: 3,
            headCommitSha: "b".repeat(40),
            publicationId: "63700000-0000-4000-8000-000000000001",
          }}
          endpoint="/adoption"
          workspaceId="workspace"
        />,
        { wrapper: PortalRootProvider },
      );
      fireEvent.click(screen.getByRole("button", { name: "Adopt configuration" }));
      const dialog = screen.getByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Verify and adopt" }));
      if (status === 200) await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      else await screen.findByText("The release changed.");
      expect(heard).toEqual(announced);
    } finally {
      window.removeEventListener(SESSION_REPOSITORIES_CHANGED_EVENT, listen);
    }
  },
);
