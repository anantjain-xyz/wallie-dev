// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MultiSelectField } from "@/components/ui/multi-select-field";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  Select,
  SelectContent,
  SelectField,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { scrollSelectOptionIntoView } from "@/components/ui/select-popup";

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  for (const name of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      value: () => false,
    });
  }
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  document.head.querySelectorAll("style[data-test-sheet]").forEach((style) => style.remove());
  document.body.removeAttribute("data-scroll-locked");
  document.body.removeAttribute("style");
});

function renderWithOverlays(children: React.ReactNode) {
  return render(<OverlayProvider>{children}</OverlayProvider>);
}

/** jsdom has no media queries: emulate the phone sheet the way `globals.css` presents it. */
function emulatePhoneSheet() {
  const style = document.createElement("style");
  style.dataset.testSheet = "";
  style.textContent = ".ui-multi-select-options { position: fixed; }";
  document.head.append(style);
}

function RepositoryField() {
  const [value, setValue] = useState("webapp");
  return (
    <SelectField
      label="Repository"
      onValueChange={setValue}
      options={[
        { label: "api-service", value: "api" },
        { label: "webapp", value: "webapp" },
      ]}
      value={value}
    />
  );
}

describe("select sheets", () => {
  it("titles the SelectField sheet with the field label and keeps listbox semantics", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<RepositoryField />);

    await user.click(screen.getByRole("combobox", { name: "Repository" }));
    const listbox = screen.getByRole("listbox", { name: "Repository" });
    expect(listbox).toHaveClass("ui-select-content", "ui-select-sheet");

    const header = listbox.querySelector(".ui-popup-sheet-header");
    expect(header).toHaveAttribute("aria-hidden", "true");
    expect(header).toHaveTextContent("Repository");
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["api-service", "webapp"]);
    expect(screen.getByRole("option", { name: "webapp" })).toHaveAttribute("aria-selected", "true");
  });

  it("dismisses on a backdrop click, not on the pointerdown, and restores focus", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<RepositoryField />);
    const trigger = screen.getByRole("combobox", { name: "Repository" });

    await user.click(trigger);
    const backdrop = document.querySelector<HTMLElement>("[data-select-sheet-backdrop]");
    expect(backdrop).toHaveAttribute("aria-hidden", "true");
    expect(backdrop).toHaveClass("ui-popup-sheet-backdrop");

    fireEvent.pointerDown(backdrop!);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.click(backdrop!);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(document.querySelector("[data-select-sheet-backdrop]")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveTextContent("webapp");
  });

  it("titles a Select with its accessible label, and popover presentation opts out", async () => {
    const user = userEvent.setup();
    renderWithOverlays(
      <>
        <Select defaultValue="all">
          <SelectTrigger accessibleLabel="Filter by status" />
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
          </SelectContent>
        </Select>
        <Select defaultValue="new">
          <SelectTrigger accessibleLabel="Sort sessions" />
          <SelectContent presentation="popover">
            <SelectItem value="new">Newest</SelectItem>
          </SelectContent>
        </Select>
      </>,
    );

    await user.click(screen.getByRole("combobox", { name: "Filter by status" }));
    expect(
      screen
        .getByRole("listbox", { name: "Filter by status" })
        .querySelector(".ui-popup-sheet-title"),
    ).toHaveTextContent("Filter by status");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("combobox", { name: "Sort sessions" }));
    const popover = screen.getByRole("listbox", { name: "Sort sessions" });
    expect(popover).not.toHaveClass("ui-select-sheet");
    expect(popover.querySelector(".ui-popup-sheet-header")).toBeNull();
    expect(document.querySelector("[data-select-sheet-backdrop]")).toBeNull();
  });

  it("scrolls the rows, never the sheet or its title, to a highlighted option", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<RepositoryField />);
    await user.click(screen.getByRole("combobox", { name: "Repository" }));
    const listbox = screen.getByRole("listbox", { name: "Repository" });
    const list = listbox.querySelector<HTMLElement>(".ui-popup-list")!;
    const option = screen.getByRole("option", { name: "api-service" });
    expect(list).toContainElement(option);
    expect(list.querySelector(".ui-popup-sheet-header")).toBeNull();

    list.scrollTop = 200;
    list.getBoundingClientRect = () => ({ top: 56 }) as DOMRect;
    option.getBoundingClientRect = () => ({ top: 10 }) as DOMRect;
    scrollSelectOptionIntoView(listbox, option);
    expect(list.scrollTop).toBe(154);
    expect(listbox.scrollTop).toBe(0);
  });

  it("closes only an open list on Escape, then the surrounding dialog on the next Escape", async () => {
    const user = userEvent.setup();
    renderWithOverlays(
      <Dialog defaultOpen>
        <DialogContent title="Invite member">
          <RepositoryField />
        </DialogContent>
      </Dialog>,
    );
    const trigger = await screen.findByRole("combobox", { name: "Repository" });

    await user.click(trigger);
    expect(screen.getByRole("listbox", { name: "Repository" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Invite member" })).toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("dropdown menu sheet", () => {
  function MoveMenu({ presentation }: { presentation?: "popover" | "sheet" }) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">Move session</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent label="Move session to" presentation={presentation}>
          <DropdownMenuItem>Plan</DropdownMenuItem>
          <DropdownMenuItem>Build</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  it("stays an anchored popover by default", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<MoveMenu />);
    await user.click(screen.getByRole("button", { name: "Move session" }));

    const menu = screen.getByRole("menu", { name: "Move session to" });
    expect(menu).not.toHaveClass("ui-menu-sheet");
    expect(menu.querySelector(".ui-popup-sheet-header")).toBeNull();
    expect(document.querySelector(".ui-popup-sheet-backdrop")).toBeNull();
  });

  it("opts into the sheet, keeps menu semantics, and closes from its backdrop", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<MoveMenu presentation="sheet" />);
    const trigger = screen.getByRole("button", { name: "Move session" });
    await user.click(trigger);

    const menu = screen.getByRole("menu", { name: "Move session to" });
    expect(menu).toHaveClass("ui-menu-content", "ui-menu-sheet");
    expect(menu.querySelector(".ui-popup-sheet-header")).toHaveAttribute("aria-hidden", "true");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Plan", "Build"]);

    const backdrop = document.querySelector<HTMLElement>(".ui-popup-sheet-backdrop")!;
    expect(menu.contains(backdrop)).toBe(false);
    fireEvent.pointerDown(backdrop);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    fireEvent.click(backdrop);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

describe("multi-select sheet", () => {
  function Stages({ inDialog = false }: { inDialog?: boolean }) {
    const [values, setValues] = useState(["plan", "build"]);
    const field = (
      <MultiSelectField
        description="Uncheck stages to skip them."
        emptyMessage="No stages."
        id="stages"
        label="Stages"
        onValuesChange={setValues}
        options={[
          { label: "Plan", value: "plan" },
          { label: "Build", value: "build" },
          { label: "Land", value: "land" },
        ]}
        summary={`${values.length} of 3 stages`}
        values={values}
      />
    );
    return inDialog ? (
      <Dialog defaultOpen>
        <DialogContent title="New session" variant="sheet">
          {field}
        </DialogContent>
      </Dialog>
    ) : (
      field
    );
  }

  it("keeps the inline disclosure behaviour outside the phone sheet", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<Stages />);
    const trigger = screen.getByRole("button", { name: "Stages 2 of 3 stages" });

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("moves focus into the phone sheet, counts the selection, and closes with Done", async () => {
    emulatePhoneSheet();
    const user = userEvent.setup();
    renderWithOverlays(<Stages />);
    const trigger = screen.getByRole("button", { name: "Stages 2 of 3 stages" });

    await user.click(trigger);
    const plan = screen.getByRole("checkbox", { name: "Plan" });
    await waitFor(() => expect(plan).toHaveFocus());
    const options = document.getElementById("stages-options")!;
    expect(options.querySelector(".ui-popup-sheet-header")).toHaveTextContent(
      "Stages2 of 3 selected",
    );

    await user.click(screen.getByRole("checkbox", { name: "Land" }));
    expect(options.querySelector(".ui-popup-sheet-header")).toHaveTextContent("3 of 3 selected");

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAccessibleName("Stages 3 of 3 stages");
  });

  it("closes on the backdrop and on Escape without closing the surrounding dialog", async () => {
    emulatePhoneSheet();
    const user = userEvent.setup();
    renderWithOverlays(<Stages inDialog />);
    const trigger = await screen.findByRole("button", { name: "Stages 2 of 3 stages" });

    await user.click(trigger);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Plan" })).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("dialog", { name: "New session" })).toBeInTheDocument();

    await user.click(trigger);
    fireEvent.click(document.querySelector<HTMLElement>(".ui-multi-select-backdrop")!);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });
});

describe("select sheet styles", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const start = css.indexOf("/* Select, multi-select and menu sheets on phones.");
  const block = css.slice(start, css.indexOf(".ui-session-creation-enter {", start));

  it("hides the sheet chrome by default and only docks below sm outside centred dialogs", () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toMatch(
      /\.ui-popup-sheet-backdrop,\s*\.ui-popup-sheet-header,\s*\.ui-multi-select-sheet-footer \{\s*display: none;/,
    );
    expect(block).toContain("@media (width < 40rem)");
    expect(block).toContain(":not(.ui-dialog-content:not(.ui-dialog-sheet) *)");
    expect(block).toContain("inset: auto 0 var(--wallie-visual-viewport-bottom-offset) !important");
    expect(block).toContain("max-height: calc(var(--wallie-visual-viewport-height) * 0.7)");
    expect(block).toContain("min-height: 48px");
  });
});
