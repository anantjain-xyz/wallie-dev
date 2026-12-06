// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  EMPTY_STATE_ILLUSTRATION_KEYS,
  EmptyStateIllustrationGraphic,
} from "@/components/ui/empty-state-illustrations";

afterEach(cleanup);

describe("EmptyStateIllustrationGraphic", () => {
  it.each(EMPTY_STATE_ILLUSTRATION_KEYS)("renders the %s graphic decoratively", (name) => {
    const { container } = render(<EmptyStateIllustrationGraphic name={name} />);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(svg).toHaveAttribute("viewBox", "0 0 120 100");
    expect(svg?.childElementCount).toBeGreaterThan(0);
  });

  it("shrinks the graphic for compact density", () => {
    const { container } = render(<EmptyStateIllustrationGraphic name="blueprint" size="compact" />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("width", "48");
    expect(svg).toHaveAttribute("height", "42");
  });
});
