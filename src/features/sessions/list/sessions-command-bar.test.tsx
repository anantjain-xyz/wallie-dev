// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SessionsCommandBar } from "@/features/sessions/list/sessions-command-bar";
import {
  readSessionListPreferences,
  sessionListPreferencesStorageKey,
  sessionListPreferencesCookieName,
  writeSessionListPreferences,
} from "@/features/sessions/list/sessions-list-preferences";
import type { SessionListQueryState } from "@/features/sessions/types";

const mocked = vi.hoisted(() => ({
  pending: false,
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useTransition: () => [mocked.pending, react.startTransition],
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mocked.push,
    refresh: mocked.refresh,
    replace: mocked.replace,
  }),
}));

const defaultQueryState: SessionListQueryState = {
  cursor: null,
  query: "",
  scope: "active",
  sort: "updated",
  stageSlug: null,
};

const scopeFacets = { active: 3, all: 5, archived: 2 };

const stageFacets = [
  { count: 2, name: "Plan", position: 0, slug: "plan" },
  { count: 1, name: "Build", position: 1, slug: "build" },
];

function setListUrl(search = "") {
  window.history.replaceState(null, "", search ? `/w/acme/sessions?${search}` : "/w/acme/sessions");
}

function renderCommandBar(queryState: SessionListQueryState = defaultQueryState) {
  const commandBar = (state: SessionListQueryState) => (
    <OverlayProvider>
      <SessionsCommandBar
        queryState={state}
        scopeFacets={scopeFacets}
        stageFacets={stageFacets}
        workspaceSlug="acme"
      />
    </OverlayProvider>
  );
  const result = render(commandBar(queryState));
  return {
    ...result,
    rerenderQueryState: (state: SessionListQueryState) => result.rerender(commandBar(state)),
  };
}

describe("SessionsCommandBar sticky filters", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setListUrl();
    document.cookie = `${sessionListPreferencesCookieName("acme")}=; Path=/w/acme; Max-Age=0`;
    mocked.pending = false;
    mocked.push.mockReset();
    mocked.refresh.mockReset();
    mocked.replace.mockReset();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    setListUrl();
  });

  it("persists All to a cookie before navigation and pushes scope=all", async () => {
    const user = userEvent.setup();
    renderCommandBar();

    await user.click(screen.getByRole("radio", { name: "All sessions 5" }));

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?scope=all", { scroll: false });
    expect(readSessionListPreferences("acme")).toEqual({
      scope: "all",
      sort: "updated",
      stageSlug: null,
    });
  });

  it("shows scope counts on the visible scope radios", () => {
    renderCommandBar();

    const scope = screen.getByRole("radiogroup", { name: "Session scope" });
    expect(scope).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Not archived 3" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "Not archived 3" })).toHaveAttribute("tabIndex", "0");
    expect(screen.getByRole("radio", { name: "Archived 2" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("radio", { name: "Archived 2" })).toHaveAttribute("tabIndex", "-1");
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveAttribute("tabIndex", "-1");
  });

  it("changes status without losing the applied search or carrying the cursor", async () => {
    const user = userEvent.setup();
    setListUrl("q=%2342&scope=archived&cursor=old");
    renderCommandBar({ ...defaultQueryState, query: "#42", scope: "archived", cursor: "old" });

    await user.click(screen.getByRole("combobox", { name: "Filter by status" }));
    await user.click(screen.getByRole("option", { name: "Failed" }));
    expect(mocked.push).toHaveBeenLastCalledWith(
      "/w/acme/sessions?q=%2342&scope=archived&status=failed",
      { scroll: false },
    );
  });

  it("uses the existing rejection filter for changes requested and stopped runs", async () => {
    const user = userEvent.setup();
    renderCommandBar();
    await user.click(screen.getByRole("combobox", { name: "Filter by status" }));
    await user.click(screen.getByRole("option", { name: "Changes requested or stopped" }));
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?status=rejected", {
      scroll: false,
    });
  });

  it("sizes the status filter to fit its longest option", async () => {
    const user = userEvent.setup();
    renderCommandBar();
    const status = screen.getByRole("combobox", { name: "Filter by status" });
    expect(status.className).toContain("max-w-[16rem]");
    await user.click(status);
    expect(screen.getByRole("listbox").className).toContain("w-max");
  });

  it("moves and selects scope radios with arrow keys", async () => {
    const user = userEvent.setup();
    renderCommandBar();

    const active = screen.getByRole("radio", { name: "Not archived 3" });
    active.focus();
    expect(active).toHaveFocus();

    await user.keyboard("{ArrowRight}");

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?scope=archived", {
      scroll: false,
    });
    expect(screen.getByRole("radio", { name: "Archived 2" })).toHaveFocus();

    await user.keyboard("{ArrowDown}");

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?scope=all", { scroll: false });
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveFocus();

    await user.keyboard("{ArrowUp}");

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?scope=archived", {
      scroll: false,
    });
    expect(screen.getByRole("radio", { name: "Archived 2" })).toHaveFocus();

    await user.keyboard("{End}");

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?scope=all", { scroll: false });
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveFocus();
  });

  it("exposes server-resolved filters in the URL without a second navigation", async () => {
    writeSessionListPreferences("acme", {
      scope: "all",
      sort: "oldest",
      stageSlug: "build",
    });
    renderCommandBar({ ...defaultQueryState, scope: "all", sort: "oldest", stageSlug: "build" });

    await waitFor(() => expect(window.location.search).toBe("?stage=build&scope=all&sort=oldest"));
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(mocked.replace).not.toHaveBeenCalled();
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("migrates legacy preferences for the next request without reloading the current list", () => {
    window.localStorage.setItem(
      sessionListPreferencesStorageKey("acme"),
      JSON.stringify({
        scope: "all",
        sort: "updated",
        stageSlug: null,
      }),
    );
    renderCommandBar();

    expect(document.cookie).toContain(sessionListPreferencesCookieName("acme"));
    expect(mocked.replace).not.toHaveBeenCalled();
    expect(mocked.push).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: "Not archived 3" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("does not expose a resumed search when synchronizing saved filters", () => {
    setListUrl("resumeSearch=f5dd1199-53d4-4e66-88a9-888555333111");
    renderCommandBar({ ...defaultQueryState, scope: "all", query: "private search" });

    expect(screen.getByRole("searchbox")).toHaveValue("private search");
    expect(window.location.search).toBe("?resumeSearch=f5dd1199-53d4-4e66-88a9-888555333111");
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("does not restore when the URL already has a sticky key", async () => {
    writeSessionListPreferences("acme", {
      scope: "all",
      sort: "updated",
      stageSlug: null,
    });
    setListUrl("scope=archived");
    renderCommandBar({ ...defaultQueryState, scope: "archived" });

    expect(await screen.findByRole("radio", { name: "Archived 2" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(mocked.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("writes defaults on Clear and pushes the bare sessions path", async () => {
    const user = userEvent.setup();
    writeSessionListPreferences("acme", {
      scope: "all",
      sort: "updated",
      stageSlug: null,
    });
    renderCommandBar({ ...defaultQueryState, scope: "all" });

    await user.click(screen.getByRole("button", { name: "Reset filters" }));

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions", { scroll: false });
    expect(readSessionListPreferences("acme")).toEqual({
      scope: "active",
      sort: "updated",
      stageSlug: null,
    });
    expect(document.cookie).toContain(sessionListPreferencesCookieName("acme"));
  });

  it("does not write search text into storage", async () => {
    const user = userEvent.setup();
    renderCommandBar({ ...defaultQueryState, scope: "all" });

    await user.type(
      screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      }),
      "auth{Enter}",
    );

    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?q=auth&scope=all", {
      scroll: false,
    });
    expect(readSessionListPreferences("acme")).toEqual({
      scope: "all",
      sort: "updated",
      stageSlug: null,
    });
    expect(readSessionListPreferences("acme")).not.toHaveProperty("query");
  });

  it("keeps create=1 when restoring sticky filters", async () => {
    writeSessionListPreferences("acme", {
      scope: "all",
      sort: "updated",
      stageSlug: null,
    });
    setListUrl("create=1");
    renderCommandBar({ ...defaultQueryState, scope: "all" });

    await waitFor(() => expect(window.location.search).toBe("?create=1&scope=all"));
    expect(mocked.replace).not.toHaveBeenCalled();
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("marks a draft as unapplied without requesting results while typing", async () => {
    const user = userEvent.setup();
    renderCommandBar();

    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      }),
      "#42",
    );

    expect(screen.getByRole("button", { name: "Search" })).toBeEnabled();
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      /^Select Search or press Enter\.$/,
    );
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it.each(["mouse", "keyboard"])(
    "submits once by %s, preserves filters, and resets pagination",
    async (method) => {
      const user = userEvent.setup();
      const filters: SessionListQueryState = {
        ...defaultQueryState,
        cursor: "page-2",
        scope: "all",
        sort: "oldest",
        stageSlug: "build",
      };
      const { rerenderQueryState } = renderCommandBar(filters);
      const search = screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      });
      await user.type(search, "auth");

      if (method === "mouse") {
        await user.click(screen.getByRole("button", { name: "Search" }));
      } else {
        await user.keyboard("{Enter}");
      }

      expect(mocked.push).toHaveBeenCalledExactlyOnceWith(
        "/w/acme/sessions?stage=build&q=auth&scope=all&sort=oldest",
        { scroll: false },
      );

      rerenderQueryState({ ...filters, query: "auth", cursor: null });
      expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
        "Results for “auth”",
      );
      expect(screen.getByRole("status", { name: "Sessions search status" })).not.toHaveTextContent(
        "Select Search or press Enter.",
      );
      expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
      await user.click(search);
      await user.keyboard("{Enter}{Enter}");
      expect(mocked.push).toHaveBeenCalledTimes(1);
    },
  );

  it("announces pending searches and later edits without stacking the old result summary", async () => {
    const user = userEvent.setup();
    const initial = { ...defaultQueryState, query: "old" };
    const { rerenderQueryState } = renderCommandBar(initial);
    const search = screen.getByRole("searchbox");
    await user.clear(search);
    await user.type(search, "auth{Enter}");

    mocked.pending = true;
    rerenderQueryState(initial);
    const status = screen.getByRole("status", { name: "Sessions search status" });
    expect(status).toHaveTextContent("Searching…");
    expect(status).not.toHaveTextContent("Results for");
    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
    await user.type(search, "entication");
    expect(status).toHaveTextContent("Latest edits aren’t applied yet.");
    expect(status).not.toHaveTextContent("Press Enter");

    mocked.pending = false;
    rerenderQueryState({ ...initial, query: "auth" });
    expect(search).toHaveValue("authentication");
    expect(status).toHaveTextContent("Select Search or press Enter. Results for “auth”");
    expect(mocked.push).toHaveBeenCalledTimes(1);
  });

  it("treats surrounding whitespace as the applied query without another request", async () => {
    const user = userEvent.setup();
    renderCommandBar({ ...defaultQueryState, query: "auth" });
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });

    await user.clear(search);
    await user.type(search, " auth {Enter}");

    expect(screen.getByRole("button", { name: "Search" })).toBeDisabled();
    expect(screen.getByRole("status", { name: "Sessions search status" })).not.toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("clears only an unapplied draft without navigation and restores input focus", async () => {
    const user = userEvent.setup();
    renderCommandBar({ ...defaultQueryState, scope: "all", stageSlug: "build" });
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });
    await user.type(search, "draft");

    await user.click(screen.getByRole("button", { name: "Clear search" }));

    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    expect(screen.getByRole("status", { name: "Sessions search status" })).not.toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(screen.getByRole("radio", { name: "All sessions 5" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("combobox", { name: "Filter by stage" })).toHaveTextContent("Build");
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("clears an applied search while preserving scope, stage, and sort", async () => {
    const user = userEvent.setup();
    renderCommandBar({
      ...defaultQueryState,
      cursor: "page-2",
      query: "auth",
      scope: "all",
      sort: "oldest",
      stageSlug: "build",
    });

    await user.click(screen.getByRole("button", { name: "Clear search" }));

    expect(mocked.push).toHaveBeenCalledExactlyOnceWith(
      "/w/acme/sessions?stage=build&scope=all&sort=oldest",
      { scroll: false },
    );
    expect(
      screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      }),
    ).toHaveValue("");
    expect(
      screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      }),
    ).toHaveFocus();
  });

  it("marks an emptied field as unapplied until keyboard submission", async () => {
    const user = userEvent.setup();
    renderCommandBar({ ...defaultQueryState, query: "auth", scope: "all" });
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });

    await user.clear(search);
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Results for “auth”",
    );
    expect(mocked.push).not.toHaveBeenCalled();

    await user.keyboard("{Enter}");
    expect(mocked.push).toHaveBeenCalledExactlyOnceWith("/w/acme/sessions?scope=all", {
      scroll: false,
    });
  });

  it("allows Clear to discard a draft and reset every filter", async () => {
    const user = userEvent.setup();
    renderCommandBar({ ...defaultQueryState, scope: "all", sort: "oldest", stageSlug: "build" });
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      }),
      "draft",
    );

    await user.click(screen.getByRole("button", { name: "Reset filters" }));

    expect(mocked.push).toHaveBeenCalledExactlyOnceWith("/w/acme/sessions", { scroll: false });
    expect(
      screen.getByRole("searchbox", {
        name: "Search sessions by title, prompt, session number, or Linear issue key",
      }),
    ).toHaveValue("");
  });

  it("synchronizes a focused search and its visible summary with history results", async () => {
    const user = userEvent.setup();
    const { rerenderQueryState } = renderCommandBar({ ...defaultQueryState, query: "new" });
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });
    await user.click(search);

    rerenderQueryState({ ...defaultQueryState, query: "old", scope: "all" });

    expect(search).toHaveValue("old");
    expect(search).toHaveFocus();
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Results for “old”",
    );
    expect(screen.getByRole("status", { name: "Sessions search status" })).not.toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("restores history after clearing the only draft control without navigation", async () => {
    const user = userEvent.setup();
    const { rerenderQueryState } = renderCommandBar();
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });
    await user.type(search, "discarded");
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(mocked.push).not.toHaveBeenCalled();
    await user.type(search, "another draft");

    rerenderQueryState({ ...defaultQueryState, query: "history" });

    expect(search).toHaveValue("history");
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Results for “history”",
    );
    expect(screen.getByRole("status", { name: "Sessions search status" })).not.toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(mocked.push).not.toHaveBeenCalled();
  });

  it("restores history when it differs from a submitted query whose results never arrived", async () => {
    const user = userEvent.setup();
    const { rerenderQueryState } = renderCommandBar();
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });
    await user.type(search, "auth{Enter}entication");

    rerenderQueryState({ ...defaultQueryState, query: "history" });

    expect(search).toHaveValue("history");
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Results for “history”",
    );
    expect(screen.getByRole("status", { name: "Sessions search status" })).not.toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(mocked.push).toHaveBeenCalledTimes(1);
  });

  it("keeps later draft edits unapplied when the submitted results arrive", async () => {
    const user = userEvent.setup();
    const { rerenderQueryState } = renderCommandBar();
    const search = screen.getByRole("searchbox", {
      name: "Search sessions by title, prompt, session number, or Linear issue key",
    });
    await user.type(search, "auth{Enter}entication");

    rerenderQueryState({ ...defaultQueryState, query: "auth" });

    expect(search).toHaveValue("authentication");
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Select Search or press Enter.",
    );
    expect(screen.getByRole("status", { name: "Sessions search status" })).toHaveTextContent(
      "Results for “auth”",
    );
    expect(mocked.push).toHaveBeenCalledTimes(1);
  });
});

describe("SessionsCommandBar phone filters", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setListUrl();
    document.cookie = `${sessionListPreferencesCookieName("acme")}=; Path=/w/acme; Max-Age=0`;
    mocked.pending = false;
    mocked.push.mockReset();
  });

  afterEach(() => {
    cleanup();
    setListUrl();
  });

  it("hides the inline controls below sm behind one Filters button", () => {
    renderCommandBar();

    expect(screen.getByRole("radiogroup", { name: "Session scope" })).toHaveClass("max-sm:hidden");
    expect(screen.getByRole("combobox", { name: "Filter by status" }).parentElement).toHaveClass(
      "max-sm:hidden",
    );
    const filters = screen.getByRole("button", { name: "Filters" });
    expect(filters).toHaveClass("sm:hidden");
    expect(filters).toHaveAttribute("aria-haspopup", "dialog");
    expect(filters).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Search" })).toHaveClass("max-sm:hidden");
    expect(screen.queryByRole("group", { name: "Active filters" })).not.toBeInTheDocument();
  });

  it("counts active non-default filters and lists them as removable chips", async () => {
    const user = userEvent.setup();
    setListUrl("q=auth&stage=build&status=failed&sort=number");
    renderCommandBar({
      ...defaultQueryState,
      query: "auth",
      sort: "number",
      stageSlug: "build",
      status: "failed",
    });

    expect(screen.getByRole("button", { name: "Filters, 3 active" })).toBeInTheDocument();
    const chips = screen.getByRole("group", { name: "Active filters" });
    expect(
      within(chips)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.textContent),
    ).toEqual([
      "Remove filter: Build",
      "Remove filter: Failed",
      "Remove filter: Session number",
      "Clear all",
    ]);

    await user.click(within(chips).getByRole("button", { name: "Remove filter: Build" }));
    expect(mocked.push).toHaveBeenLastCalledWith(
      "/w/acme/sessions?q=auth&sort=number&status=failed",
      { scroll: false },
    );

    await user.click(within(chips).getByRole("button", { name: "Clear all" }));
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions?q=auth", { scroll: false });
  });

  it("edits filters as a draft in the sheet and applies them in one navigation", async () => {
    const user = userEvent.setup();
    setListUrl("q=auth");
    renderCommandBar({ ...defaultQueryState, query: "auth" });

    const filters = screen.getByRole("button", { name: "Filters" });
    await user.click(filters);
    const sheet = await screen.findByRole("dialog", { name: "Filters and sort" });
    expect(filters).toHaveAttribute("aria-expanded", "true");
    expect(filters).toHaveAttribute("aria-controls", sheet.id);

    const show = within(sheet).getByRole("group", { name: "Show" });
    expect(within(show).getByRole("radio", { name: "Not archived 3" })).toBeChecked();
    await user.click(within(show).getByRole("radio", { name: "Archived 2" }));
    await user.click(
      within(within(sheet).getByRole("group", { name: "Stage" })).getByRole("radio", {
        name: "Plan 2",
      }),
    );
    await user.click(
      within(within(sheet).getByRole("group", { name: "Status" })).getByRole("radio", {
        name: "Awaiting review",
      }),
    );
    expect(mocked.push).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole("button", { name: "Show results" }));
    expect(mocked.push).toHaveBeenCalledTimes(1);
    expect(mocked.push).toHaveBeenLastCalledWith(
      "/w/acme/sessions?stage=plan&q=auth&scope=archived&status=awaiting_review",
      { scroll: false },
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(filters).toHaveFocus();
  });

  it("resets the draft with Clear all and skips navigation when nothing changed", async () => {
    const user = userEvent.setup();
    setListUrl("stage=build");
    const { rerenderQueryState } = renderCommandBar({ ...defaultQueryState, stageSlug: "build" });

    await user.click(screen.getByRole("button", { name: "Filters, 1 active" }));
    const sheet = await screen.findByRole("dialog", { name: "Filters and sort" });
    await user.click(within(sheet).getByRole("button", { name: "Clear all" }));
    expect(
      within(within(sheet).getByRole("group", { name: "Stage" })).getByRole("radio", {
        name: "All stages",
      }),
    ).toBeChecked();
    await user.click(within(sheet).getByRole("button", { name: "Show results" }));
    expect(mocked.push).toHaveBeenLastCalledWith("/w/acme/sessions", { scroll: false });

    mocked.push.mockReset();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    setListUrl();
    rerenderQueryState(defaultQueryState);
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    const reopened = await screen.findByRole("dialog", { name: "Filters and sort" });
    await user.click(within(reopened).getByRole("button", { name: "Show results" }));
    expect(mocked.push).not.toHaveBeenCalled();
  });
});
