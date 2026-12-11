// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Verdict } from "./verdict";

afterEach(cleanup);

describe("Verdict", () => {
  it("is a region named by its headline, with one supporting sentence and one action", () => {
    render(
      <Verdict
        action={<a href="/inbox">Open 4 waiting reviews</a>}
        detail="Most of the wait is in the plan stage."
        headline="Review wait doubled to 6h."
        tone="warn"
      />,
    );
    const region = screen.getByRole("region", { name: "Review wait doubled to 6h." });
    expect(region).toHaveAttribute("data-tone", "warn");
    expect(region.querySelector('[aria-hidden="true"]')).toHaveClass(
      "bg-warning-soft",
      "text-warning",
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      "Review wait doubled to 6h.",
    );
    expect(screen.getByText("Most of the wait is in the plan stage.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open 4 waiting reviews" })).toBeInTheDocument();
  });

  it.each([
    ["good", "bg-success-soft", "text-success"],
    ["bad", "bg-danger-soft", "text-danger"],
    ["neutral", "bg-accent-soft", "text-accent"],
    ["warn", "bg-warning-soft", "text-warning"],
  ] as const)("marks the %s tone on the glyph, not a side stripe", (tone, fill, text) => {
    render(<Verdict headline="Headline" tone={tone} />);
    const region = screen.getByRole("region");
    expect(region.querySelector('[aria-hidden="true"]')).toHaveClass(fill, text);
    expect(region.className).not.toMatch(/\bborder-[lse]-/u);
  });

  it("shows the count in the numbered variant and keeps the glyph out of the name", () => {
    const { container } = render(<Verdict count={5} headline="5 proposals need your decision." />);
    const glyph = container.querySelector('[aria-hidden="true"]');
    expect(glyph).toHaveTextContent("5");
    expect(glyph).toHaveClass("text-accent");
    expect(screen.getByRole("region")).toHaveAccessibleName("5 proposals need your decision.");
  });

  it("can sit one heading level lower", () => {
    render(<Verdict headingLevel={3} headline="Nothing failed." tone="good" />);
    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent("Nothing failed.");
  });
});
