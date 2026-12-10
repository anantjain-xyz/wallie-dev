// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  adjacentListIndex,
  useListKeyboardNavigation,
} from "@/components/app-shell/list-keyboard-navigation";
import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";

describe("adjacentListIndex", () => {
  it("starts at the first row when nothing is current", () => {
    expect(adjacentListIndex(-1, 3, 1)).toBe(0);
    expect(adjacentListIndex(-1, 3, -1)).toBe(0);
  });

  it("moves one row and stops at both ends", () => {
    expect(adjacentListIndex(0, 3, 1)).toBe(1);
    expect(adjacentListIndex(1, 3, -1)).toBe(0);
    expect(adjacentListIndex(2, 3, 1)).toBeNull();
    expect(adjacentListIndex(0, 3, -1)).toBeNull();
  });

  it("does nothing for an empty list", () => {
    expect(adjacentListIndex(-1, 0, 1)).toBeNull();
    expect(adjacentListIndex(-1, 0, -1)).toBeNull();
  });
});

function List({ editing = [] as string[], rows }: { editing?: string[]; rows: string[] }) {
  const ref = useRef<HTMLUListElement>(null);
  useListKeyboardNavigation({
    containerRef: ref,
    labels: { next: "Next row", previous: "Previous row" },
    sourceId: "test-list",
  });
  return (
    <ul ref={ref}>
      <li>Group header</li>
      {rows.map((row) => (
        <li data-list-nav-row="" key={row}>
          {editing.includes(row) ? (
            <input aria-label={`${row} title`} />
          ) : (
            <a data-list-nav-target="" href={`#${row}`}>
              {row}
            </a>
          )}
          <button type="button">{row} menu</button>
        </li>
      ))}
    </ul>
  );
}

describe("useListKeyboardNavigation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    const root = document.createElement("div");
    root.id = OVERLAY_ROOT_ID;
    document.body.append(root);
  });

  afterEach(() => {
    cleanup();
    document.getElementById(OVERLAY_ROOT_ID)?.remove();
  });

  async function renderList(props: Parameters<typeof List>[0]) {
    const view = render(
      <OverlayProvider>
        <WorkspaceShortcutsProvider>
          <input aria-label="Search" />
          <List {...props} />
        </WorkspaceShortcutsProvider>
      </OverlayProvider>,
    );
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    return view;
  }

  const press = (key: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });

  it("moves focus between row targets with j and k without wrapping", async () => {
    await renderList({ rows: ["One", "Two", "Three"] });

    press("j");
    expect(screen.getByRole("link", { name: "One" })).toHaveFocus();
    press("j");
    expect(screen.getByRole("link", { name: "Two" })).toHaveFocus();
    press("j");
    press("j");
    expect(screen.getByRole("link", { name: "Three" })).toHaveFocus();
    press("k");
    expect(screen.getByRole("link", { name: "Two" })).toHaveFocus();
    press("k");
    press("k");
    expect(screen.getByRole("link", { name: "One" })).toHaveFocus();
  });

  it("starts at the first row for k and moves relative to focus inside a row", async () => {
    await renderList({ rows: ["One", "Two", "Three"] });

    press("k");
    expect(screen.getByRole("link", { name: "One" })).toHaveFocus();

    screen.getByRole("button", { name: "Two menu" }).focus();
    press("j");
    expect(screen.getByRole("link", { name: "Three" })).toHaveFocus();
  });

  it("skips rows without a focus target", async () => {
    await renderList({ editing: ["Two"], rows: ["One", "Two", "Three"] });

    press("j");
    press("j");
    expect(screen.getByRole("link", { name: "Three" })).toHaveFocus();
  });

  it("ignores j and k while typing or with a modifier", async () => {
    await renderList({ rows: ["One", "Two"] });

    const search = screen.getByRole("textbox", { name: "Search" });
    search.focus();
    press("j");
    expect(search).toHaveFocus();

    (document.activeElement as HTMLElement).blur();
    press("j", { ctrlKey: true });
    press("j", { metaKey: true });
    press("j", { altKey: true });
    expect(document.body).toHaveFocus();
  });

  it("ignores j and k while a dialog is open", async () => {
    await renderList({ rows: ["One", "Two"] });

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.getElementById(OVERLAY_ROOT_ID)?.append(dialog);

    press("j");
    expect(document.body).toHaveFocus();
  });

  it("lists J and K under On this page while the list is mounted", async () => {
    const view = await renderList({ rows: ["One", "Two"] });

    press("?");
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    const page = within(dialog).getByRole("heading", { name: "On this page" }).closest("section");
    expect(page).not.toBeNull();
    expect(within(page!).getByText("Next row")).toBeInTheDocument();
    expect(within(page!).getByText("Previous row")).toBeInTheDocument();
    expect(within(page!).getAllByText("J").length).toBeGreaterThan(0);
    expect(within(page!).getAllByText("K").length).toBeGreaterThan(0);
    view.unmount();
  });

  it("unregisters J and K when the list unmounts", async () => {
    const view = await renderList({ rows: ["One", "Two"] });
    view.rerender(
      <OverlayProvider>
        <WorkspaceShortcutsProvider>
          <input aria-label="Search" />
        </WorkspaceShortcutsProvider>
      </OverlayProvider>,
    );

    press("j");
    expect(document.body).toHaveFocus();
  });
});
