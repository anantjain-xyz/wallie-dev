// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { Switch } from "./switch";

afterEach(cleanup);

it("is a labelled native switch that reports the requested state", () => {
  const onChange = vi.fn();
  render(
    <label>
      <Switch checked={false} onChange={(event) => onChange(event.currentTarget.checked)} />
      Live
    </label>,
  );

  const control = screen.getByRole("switch", { name: "Live" });
  expect(control).not.toBeChecked();
  fireEvent.click(screen.getByText("Live"));
  expect(onChange).toHaveBeenCalledWith(true);
});

it("draws its knob without the glass kit", () => {
  const { container } = render(<Switch checked disabled readOnly />);

  expect(screen.getByRole("switch")).toBeDisabled();
  expect(container.querySelector(".ui-switch-knob > [data-glass-highlight]")).not.toBeNull();
});
