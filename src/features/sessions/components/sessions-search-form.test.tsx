// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { SessionsSearchForm } from "@/features/sessions/components/sessions-search-form";

function Harness({ initialDraft = "" }: { initialDraft?: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(initialDraft);
  return (
    <WorkspaceShortcutsProvider>
      <SessionsSearchForm
        accessibleLabel="Search sessions"
        appliedQuery=""
        description="Search by title."
        draft={draft}
        inputId="sessions-search"
        inputRef={inputRef}
        onClear={() => setDraft("")}
        onDraftChange={setDraft}
        onSearch={() => undefined}
        pending={false}
        placeholder="Search sessions…"
        showClear={false}
      />
    </WorkspaceShortcutsProvider>
  );
}

describe("SessionsSearchForm shortcut", () => {
  afterEach(cleanup);

  it("focuses the search input on / without inserting the character", async () => {
    const user = userEvent.setup();
    const events: KeyboardEvent[] = [];
    const observe = (event: KeyboardEvent) => events.push(event);
    document.addEventListener("keydown", observe);
    try {
      render(<Harness />);
      await waitFor(() =>
        expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull(),
      );
      const input = screen.getByRole("searchbox");

      await user.keyboard("/");

      expect(events.some((event) => event.key === "/" && event.defaultPrevented)).toBe(true);
      expect(input).toHaveFocus();
      expect(input).toHaveValue("");
    } finally {
      document.removeEventListener("keydown", observe);
    }
  });

  it("shows a / keycap hint while the field is empty and unfocused", () => {
    render(<Harness />);
    expect(screen.getByText("/")).toBeInTheDocument();
  });

  it("hides the hint when the field already has a query", () => {
    render(<Harness initialDraft="c?g" />);
    expect(screen.queryByText("/")).toBeNull();
  });

  it("focuses the search input on / when the caller passes a callback ref", async () => {
    const ref: { current: HTMLInputElement | null } = { current: null };
    render(
      <WorkspaceShortcutsProvider>
        <SessionsSearchForm
          accessibleLabel="Search sessions"
          appliedQuery=""
          description="Search by title."
          draft=""
          inputId="sessions-search-callback"
          inputRef={(element) => {
            ref.current = element;
          }}
          onClear={() => undefined}
          onDraftChange={() => undefined}
          onSearch={() => undefined}
          pending={false}
          placeholder="Search sessions…"
          showClear={false}
        />
      </WorkspaceShortcutsProvider>,
    );
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    fireEvent.keyDown(document.body, { key: "/" });

    expect(ref.current).not.toBeNull();
    expect(ref.current).toHaveFocus();
  });
});
