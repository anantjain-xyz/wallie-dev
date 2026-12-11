// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";
import {
  SessionRowIsland,
  SessionsLedger,
  type SessionRowIslandSession,
} from "@/features/sessions/list/session-row-actions";
import { SessionsLedgerVisibilityProvider } from "@/features/sessions/list/sessions-ledger-visibility";

const router = vi.hoisted(() => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function session(number: number, archivedAt: string | null = null): SessionRowIslandSession {
  return {
    archivedAt,
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    latestRunStatus: null,
    number,
    phaseStatus: "awaiting_review",
    title: `Session ${number}`,
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function renderLedger(sessions: SessionRowIslandSession[]) {
  return render(
    <OverlayProvider>
      <WorkspaceShortcutsProvider>
        <SessionsLedgerVisibilityProvider
          emptyFallback={<p>No sessions</p>}
          sessionIds={sessions.map(({ id }) => id)}
        >
          <SessionsLedger>
            {sessions.map((item) => (
              <SessionRowIsland
                connections={null}
                detailHref={`/w/acme/sessions/${item.number}?returnTo=%2Fw%2Facme%2Fsessions`}
                key={item.id}
                repositoryLabel={null}
                scope="active"
                session={item}
                stageName="Plan"
                updated="1d"
              />
            ))}
          </SessionsLedger>
        </SessionsLedgerVisibilityProvider>
      </WorkspaceShortcutsProvider>
    </OverlayProvider>,
  );
}

const link = (number: number) =>
  screen.getByRole("link", { name: `Open session #${number}: Session ${number}` });
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });

describe("SessionsLedger J/K navigation", () => {
  beforeAll(() => {
    // The title tooltip opens on focus and measures itself.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  beforeEach(() => {
    window.localStorage.clear();
    const root = document.createElement("div");
    root.id = OVERLAY_ROOT_ID;
    document.body.append(root);
  });

  afterEach(() => {
    cleanup();
    document.getElementById(OVERLAY_ROOT_ID)?.remove();
    vi.clearAllMocks();
  });

  async function waitForRuntime() {
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
  }

  it("moves focus between session title links and skips hidden rows", async () => {
    // Session 2 is archived, so the Active scope hides it.
    renderLedger([session(1), session(2, "2026-12-02T00:00:00.000Z"), session(3), session(4)]);
    await waitForRuntime();
    expect(
      screen.queryByRole("link", { name: "Open session #2: Session 2" }),
    ).not.toBeInTheDocument();

    press("j");
    expect(link(1)).toHaveFocus();
    press("j");
    expect(link(3)).toHaveFocus();
    press("j");
    expect(link(4)).toHaveFocus();
    press("j");
    expect(link(4)).toHaveFocus();
    press("k");
    expect(link(3)).toHaveFocus();
    expect(link(3)).toHaveAttribute("href", expect.stringContaining("returnTo="));
  });

  it("lists Next session and Previous session under On this page", async () => {
    renderLedger([session(1), session(2)]);
    await waitForRuntime();

    press("?");
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    const page = within(dialog).getByRole("heading", { name: "On this page" }).closest("section");
    expect(page).not.toBeNull();
    expect(within(page!).getByText("Next session")).toBeInTheDocument();
    expect(within(page!).getByText("Previous session")).toBeInTheDocument();
  });
});
