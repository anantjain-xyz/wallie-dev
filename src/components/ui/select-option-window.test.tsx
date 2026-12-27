// @vitest-environment jsdom

import { type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SelectField, type SelectOption } from "./select";

type SelectFieldProps = ComponentProps<typeof SelectField>;

const ROW_HEIGHT = 36;
const repositories = (count: number): SelectOption[] =>
  Array.from({ length: count }, (_, index) => ({
    label: `acme/${index === 2_500 ? "website" : `service-${index}`}`,
    value: `repository-${index}`,
  }));

const trigger = () => screen.getByRole("combobox", { name: /^Repository/ });
const mounted = () => screen.getAllByRole("option");
const list = () => document.querySelector<HTMLElement>(".ui-popup-list")!;
const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const focused = () => ({
  position: document.activeElement?.getAttribute("aria-posinset"),
  text: document.activeElement?.textContent,
});

/** Rows the list keeps room for: mounted ones plus the height of the skipped blocks. */
function rowsOfHeight() {
  const skipped = [...list().children]
    .filter((child) => child.getAttribute("role") !== "option")
    .map((child) => Number(/\* (\d+)\)/.exec((child as HTMLElement).style.height)?.[1]));
  return mounted().length + skipped.reduce((total, rows) => total + rows, 0);
}

function scrollToRow(row: number) {
  const element = list();
  Object.defineProperty(element, "scrollTop", { configurable: true, value: row * ROW_HEIGHT });
  act(() => void element.dispatchEvent(new Event("scroll")));
}

describe("SelectField with a long list", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("mounts a bounded number of options and announces the size of the whole list", () => {
    render(
      <SelectField label="Repository" options={repositories(3_000)} value="repository-1500" />,
    );
    fireEvent.click(trigger());

    expect(mounted().length).toBeLessThanOrEqual(80);
    expect(rowsOfHeight()).toBe(3_000);
    expect(focused()).toEqual({ position: "1501", text: "acme/service-1500" });
    for (const option of mounted()) expect(option.getAttribute("aria-setsize")).toBe("3000");
  });

  it("reaches every option with the keyboard and typeahead", () => {
    const onValueChange = vi.fn();
    render(
      <SelectField
        emptyOption={{ label: "None", value: "" }}
        label="Repository"
        onValueChange={onValueChange}
        options={repositories(3_000)}
        value=""
      />,
    );
    fireEvent.click(trigger());
    expect(focused()).toEqual({ position: "1", text: "None" });

    press("ArrowUp");
    expect(focused()).toEqual({ position: "3001", text: "acme/service-2999" });
    press("ArrowDown");
    expect(focused()).toEqual({ position: "1", text: "None" });
    press("End");
    expect(focused().position).toBe("3001");
    press("Home");
    expect(focused().position).toBe("1");
    for (const key of "acme/w") press(key);
    expect(focused()).toEqual({ position: "2502", text: "acme/website" });
    expect(mounted().length).toBeLessThanOrEqual(80);
    expect(rowsOfHeight()).toBe(3_001);

    press("Enter");
    expect(onValueChange).toHaveBeenCalledWith("repository-2500");
  });

  it("follows the scroll position without unmounting or moving the focused option", () => {
    render(
      <SelectField label="Repository" options={repositories(3_000)} value="repository-1500" />,
    );
    fireEvent.click(trigger());
    const option = document.activeElement;

    for (const row of [1_490, 1_530, 2_000, 2_990, 1_495, 900, 0]) {
      scrollToRow(row);
      const positions = mounted().map((element) => Number(element.getAttribute("aria-posinset")));
      for (let visible = row; visible < row + 10; visible += 1)
        expect(positions).toContain(visible + 1);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(positions.length).toBeLessThanOrEqual(80);
      expect(rowsOfHeight()).toBe(3_000);
      expect(document.activeElement).toBe(option);
      // Reduced motion gives every element a transition; a block must not animate its height.
      for (const block of list().querySelectorAll<HTMLElement>(":scope > [aria-hidden]"))
        expect(block.style.transitionProperty).toBe("none");
    }
  });

  it("keeps the focused option when the options change while the list is open", () => {
    let resize = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const field = (props: Partial<SelectFieldProps>) => (
      <SelectField label="Repository" options={repositories(99)} value="repository-50" {...props} />
    );
    const { rerender } = render(field({}));
    fireEvent.click(trigger());
    const option = document.activeElement;
    expect(option?.textContent).toBe("acme/service-50");
    scrollToRow(85);

    rerender(field({ options: repositories(3_000) }));
    expect(document.activeElement).toBe(option);
    expect(rowsOfHeight()).toBe(3_000);
    expect(mounted().length).toBeLessThanOrEqual(80);
    // The browser reports the size of a newly observed list before the next paint; the window
    // then moves to the current scroll position.
    act(() => resize());
    for (let row = 86; row <= 95; row += 1)
      expect(list().querySelector(`[aria-posinset="${row}"]`)).not.toBeNull();
    scrollToRow(2_000);
    expect(list().querySelector('[aria-posinset="2005"]')).not.toBeNull();

    const groups = [{ label: "Archived", options: [{ label: "Old", value: "old" }] }];
    rerender(field({ groups, options: repositories(150) }));
    expect(document.activeElement).toBe(option);
    expect(mounted()).toHaveLength(151);

    rerender(field({ options: repositories(150) }));
    expect(document.activeElement).toBe(option);
    rerender(field({ options: repositories(90) }));
    expect(document.activeElement).toBe(option);
    expect(mounted()).toHaveLength(90);
    press("ArrowDown");
    expect(focused().text).toBe("acme/service-51");
  });

  it("keeps the scroll height right when the rows change height in an open list", () => {
    const rowHeight = (height: number) => (
      <style>{`[role="option"] { height: ${height}px; }`}</style>
    );
    const field = <SelectField label="Repository" options={repositories(3_000)} value="" />;
    const { rerender } = render(
      <>
        {rowHeight(36)}
        {field}
      </>,
    );
    fireEvent.click(trigger());
    expect(list().style.getPropertyValue("--select-row-height")).toBe("36px");

    // Narrow windows have taller rows. The list can stay the same size, so only the window reports it.
    rerender(
      <>
        {rowHeight(44)}
        {field}
      </>,
    );
    fireEvent(window, new Event("resize"));
    expect(list().style.getPropertyValue("--select-row-height")).toBe("44px");
  });

  it.each([
    ["short", { options: repositories(100) }, 100],
    ["wrapping", { options: repositories(150), wrap: true }, 150],
    [
      "grouped",
      {
        groups: [{ label: "Archived", options: [{ label: "Old", value: "old" }] }],
        options: repositories(150),
      },
      151,
    ],
  ])("mounts every option of a %s list", (_, props, count) => {
    render(<SelectField label="Repository" {...props} />);
    fireEvent.click(trigger());

    expect(mounted()).toHaveLength(count);
    expect(document.querySelector("[aria-setsize]")).toBeNull();
    expect(list().querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });
});
