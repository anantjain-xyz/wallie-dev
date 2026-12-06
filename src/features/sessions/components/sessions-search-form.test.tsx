// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { SessionsSearchForm } from "@/features/sessions/components/sessions-search-form";

function Harness({ draft = "" }: { draft?: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <WorkspaceShortcutsProvider>
      <SessionsSearchForm
        accessibleLabel="Search sessions"
        appliedQuery=""
        description="Search by title."
        draft={draft}
        inputId="sessions-search"
        inputRef={inputRef}
        onClear={() => undefined}
        onDraftChange={() => undefined}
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
    render(<Harness />);
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    const input = screen.getByRole("searchbox");

    fireEvent.keyDown(document.body, { key: "/" });

    expect(input).toHaveFocus();
    expect(input).toHaveValue("");
  });

  it("shows a / keycap hint while the field is empty and unfocused", () => {
    render(<Harness />);
    expect(screen.getByText("/")).toBeInTheDocument();
  });

  it("hides the hint when the field already has a query", () => {
    render(<Harness draft="c?g" />);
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
