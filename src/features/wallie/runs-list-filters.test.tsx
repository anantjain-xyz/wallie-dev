// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";
import type { RunCatalogQuery } from "@/features/wallie/run-catalog-contracts";
import { RunsListFilters } from "@/features/wallie/runs-list-filters";

const mocked = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocked }));

const WORKSPACE_ID = "a0000000-0000-4000-8000-000000000001";
const SESSION_ID = "b0000000-0000-4000-8000-000000000001";
const OTHER_SESSION_ID = "b0000000-0000-4000-8000-000000000002";
const STAGE_ID = "c0000000-0000-4000-8000-000000000001";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderFilters(query: RunCatalogQuery, extra: { promptFilterLabel?: string } = {}) {
  return render(
    <PortalRootProvider>
      <RunsListFilters
        invalidQuery={false}
        loadedAt="2026-11-14T21:00:00.000Z"
        query={query}
        sessionOption={
          query.sessionId ? { id: SESSION_ID, label: "#42 Improve sign-in reliability" } : null
        }
        stages={[{ id: STAGE_ID, label: "Build" }]}
        workspaceId={WORKSPACE_ID}
        workspaceSlug="acme"
        {...extra}
      />
    </PortalRootProvider>,
  );
}

function pushedParams(call = 0) {
  return Object.fromEntries(
    new URL(mocked.push.mock.calls[call]?.[0], "https://wallie.test").searchParams,
  );
}

describe("Runs list filters on phones", () => {
  it("is one row with no chip row when nothing is applied", async () => {
    renderFilters({});
    const filters = screen.getByRole("button", { name: "Filters, 0 applied" });
    expect(filters.closest("div.sm\\:hidden")).not.toBeNull();
    expect(screen.queryByRole("group", { name: "Applied run filters" })).toBeNull();
    // The desktop bar is still rendered, hidden below `sm`.
    expect(screen.getByRole("group", { name: "Run filters" })).toHaveClass("max-sm:hidden");

    await userEvent.click(screen.getByRole("button", { name: "Failed" }));
    expect(pushedParams()).toEqual({ status: "error" });
  });

  it("shows applied filters as removable chips with a count and Clear all", async () => {
    renderFilters(
      {
        status: "error",
        provider: "codex",
        stageId: STAGE_ID,
        sessionId: SESSION_ID,
        agentId: "a",
      },
      { promptFilterLabel: "Planner r3" },
    );
    expect(screen.getByRole("button", { name: "Filters, 5 applied" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Failed" })).toBeNull();
    const chips = within(screen.getByRole("group", { name: "Applied run filters" }));
    expect(chips.getAllByRole("button").map((chip) => chip.textContent)).toEqual([
      "Remove filter: Status Failed× ",
      "Remove filter: Stage Build× ",
      "Remove filter: Harness Codex× ",
      "Remove filter: Session #42 Improve sign-in reliability× ",
      "Remove filter: agent prompt revision Planner r3× ",
    ]);
    expect(chips.getByRole("link", { name: "Clear all" })).toHaveAttribute("href", "/w/acme/runs");

    await userEvent.click(chips.getByRole("button", { name: /Remove filter: Harness/ }));
    expect(pushedParams()).toEqual({
      status: "error",
      stageId: STAGE_ID,
      sessionId: SESSION_ID,
      agentId: "a",
    });
  });

  it("offers every supported harness", () => {
    renderFilters({ provider: "pi" });
    const harness = within(screen.getByRole("group", { name: "Run filters" })).getByRole(
      "combobox",
      { name: /harness/i },
    );
    expect(harness).toHaveTextContent("Pi");
  });

  it("moves every control into a sheet whose choices apply at once", async () => {
    const fetch = vi.fn(async () =>
      Response.json([{ id: OTHER_SESSION_ID, label: "#43 Check release logs" }]),
    );
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    renderFilters({ sessionId: SESSION_ID });

    await user.click(screen.getByRole("button", { name: "Filters, 1 applied" }));
    const sheet = await screen.findByRole("dialog", { name: "Filters" });
    expect(sheet).toHaveClass("ui-dialog-sheet");
    const status = within(sheet).getByRole("group", { name: "Status" });
    expect(within(status).getByRole("radio", { name: "All" })).toBeChecked();

    await user.click(within(status).getByRole("radio", { name: "Running" }));
    expect(pushedParams(0)).toEqual({ status: "running", sessionId: SESSION_ID });

    await user.click(
      within(within(sheet).getByRole("group", { name: "Harness" })).getByRole("radio", {
        name: "Claude Code",
      }),
    );
    // The mocked router never navigates, so each choice starts again from the rendered query.
    expect(pushedParams(1)).toEqual({
      provider: "claude-code",
      sessionId: SESSION_ID,
    });

    // The session picker is an inline list in the sheet body, current selection first.
    const sessions = within(within(sheet).getByRole("list", { name: "Session matches" }));
    expect(sessions.getByRole("radio", { name: "#42 Improve sign-in reliability" })).toBeChecked();
    await user.type(within(sheet).getByRole("searchbox", { name: "Search sessions" }), "#43");
    await user.click(await sessions.findByRole("radio", { name: "#43 Check release logs" }));
    expect(fetch).toHaveBeenLastCalledWith(
      `/api/workspaces/${WORKSPACE_ID}/runs/session-options?${new URLSearchParams({ factory: "all", q: "#43" })}`,
      expect.anything(),
    );
    expect(pushedParams(2)).toEqual({ sessionId: OTHER_SESSION_ID });

    // Footer: Clear first in DOM order, the primary "Show runs" last (drawn on top on phones).
    const actions = within(sheet)
      .getAllByRole("button")
      .filter((button) => button.closest("footer"));
    expect(actions.map((button) => button.textContent)).toEqual(["Clear", "Show runs"]);
    await user.click(actions[0]!);
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/runs", { scroll: false });
    await user.click(actions[1]!);
    expect(screen.queryByRole("dialog", { name: "Filters" })).toBeNull();
  });
});
