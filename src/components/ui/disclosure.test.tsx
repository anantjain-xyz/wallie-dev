// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";

import { Disclosure } from "@/components/ui/disclosure";

const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

afterEach(cleanup);

describe("Disclosure", () => {
  it("renders a native details element that opens from its summary", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <Disclosure meta="2" summary="Archived stages">
        <p>Review</p>
      </Disclosure>,
    );
    const details = container.querySelector("details");
    const summary = container.querySelector("summary");

    expect(details).toHaveClass("ui-disclosure");
    expect(details).not.toHaveAttribute("open");
    expect(summary).toHaveTextContent("Archived stages, 2");
    expect(summary?.querySelector(".sr-only")).toHaveTextContent(",");
    expect(summary?.querySelector("svg")).toHaveAttribute("aria-hidden", "true");

    await user.click(screen.getByText("Archived stages"));
    expect(details).toHaveAttribute("open");
    expect(screen.getByText("Review")).toBeVisible();

    expect((await axe.run(container)).violations).toEqual([]);
  });

  it("renders a zero count and omits empty meta", () => {
    const { container, rerender } = render(
      <Disclosure meta={0} summary="Archived stages">
        <p>None</p>
      </Disclosure>,
    );
    expect(container.querySelector(".ui-disclosure-meta")).toHaveTextContent("0");

    rerender(
      <Disclosure meta={false} summary="Archived stages">
        <p>None</p>
      </Disclosure>,
    );
    expect(container.querySelector(".ui-disclosure-meta")).toBeNull();
  });

  it("owns its open state: defaultOpen opens it but never collapses it", async () => {
    const user = userEvent.setup();
    const view = (defaultOpen: boolean) => (
      <Disclosure defaultOpen={defaultOpen} summary="All checks">
        <p>Checks</p>
      </Disclosure>
    );
    const { container, rerender } = render(view(true));
    const details = container.querySelector("details");
    expect(details).toHaveAttribute("open");

    // The request clearing must not close it under the person reading it.
    rerender(view(false));
    expect(details).toHaveAttribute("open");

    await user.click(screen.getByText("All checks"));
    await waitFor(() => expect(details).not.toHaveAttribute("open"));
    rerender(view(false));
    expect(details).not.toHaveAttribute("open");

    // A new request opens it again.
    rerender(view(true));
    expect(details).toHaveAttribute("open");
  });

  it("passes details props through and keeps nested disclosures independent", () => {
    const { container } = render(
      <Disclosure className="border-t" defaultOpen summary="Outer">
        <Disclosure summary="Inner">
          <p>Nested</p>
        </Disclosure>
      </Disclosure>,
    );
    const [outer, inner] = container.querySelectorAll("details");

    expect(outer).toHaveAttribute("open");
    expect(outer).toHaveClass("ui-disclosure", "border-t");
    expect(inner).not.toHaveAttribute("open");
  });

  it("hides the native marker and turns only its own chevron", () => {
    expect(stylesheet).toMatch(/\.ui-disclosure > summary \{\s*list-style: none;/u);
    expect(stylesheet).toMatch(
      /\.ui-disclosure > summary::-webkit-details-marker \{\s*display: none;/u,
    );
    expect(stylesheet).toMatch(/\.ui-disclosure-icon \{[^}]*transform: rotate\(-90deg\);/u);
    expect(stylesheet).toMatch(
      /\.ui-disclosure\[open\] > summary > \.ui-disclosure-icon \{\s*transform: rotate\(0deg\);/u,
    );
    expect(stylesheet).toMatch(
      /prefers-reduced-motion: reduce\) \{\s*\.ui-disclosure-icon \{\s*transition: none;/u,
    );
  });
});
