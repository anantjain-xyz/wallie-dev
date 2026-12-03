// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FactList, NextSteps, Stepper } from "./lists";

afterEach(cleanup);

describe("Stepper", () => {
  it("is an ordered list that marks done and current steps", () => {
    render(
      <Stepper
        label="Route work"
        steps={[
          { caption: "All trials finished", label: "Compare", state: "done" },
          { caption: "Saves a draft only", label: "Draft routing change", state: "current" },
          { caption: "Not started", label: "Activate", state: "upcoming" },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "Route work" });
    const items = within(list).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("CompareDone. All trials finished");
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[2]).not.toHaveAttribute("aria-current");
    expect(items[2]).toHaveTextContent("3ActivateNot started");
  });
});

describe("Stepper keys", () => {
  it("renders repeated step labels without a duplicate-key warning", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Stepper
        label="Review loop"
        steps={[
          { label: "Review", state: "done" },
          { label: "Revise", state: "done" },
          { key: "second-review", label: "Review", state: "current" },
          { label: "Review", state: "upcoming" },
        ]}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("keeps a caller's key apart from another step's positional key", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Stepper
        label="Review loop"
        steps={[
          { key: "1:Review", label: "Plan", state: "done" },
          { label: "Review", state: "current" },
        ]}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("NextSteps", () => {
  it("numbers the follow-ups in order, each with its action", () => {
    render(
      <NextSteps
        items={[
          {
            action: <a href="/inbox">Open</a>,
            detail: "Plan stage, oldest 1d",
            title: "Review 3 waiting artifacts",
          },
          { detail: "Last run 9 days ago", title: "Re-run the suite" },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "What to do next" });
    expect(list.tagName).toBe("OL");
    const [first, second] = within(list).getAllByRole("listitem");
    expect(within(first!).getByRole("link", { name: "Open" })).toBeInTheDocument();
    expect(first!.querySelector('[aria-hidden="true"]')).toHaveTextContent("1");
    expect(second).toHaveTextContent("Re-run the suite");
  });
});

describe("FactList", () => {
  it("pairs labels and values in a description list", () => {
    render(
      <FactList
        items={[
          { label: "Scorer", value: "Acceptance criteria" },
          { label: "Spend", value: "unavailable" },
        ]}
      />,
    );
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Scorer",
      "Spend",
    ]);
    expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
      "Acceptance criteria",
      "unavailable",
    ]);
  });

  it("can sit on one line", () => {
    const { container } = render(
      <FactList items={[{ label: "Last update", value: "2 Jan" }]} layout="inline" />,
    );
    expect(container.querySelector("dl")).toHaveClass("flex", "flex-wrap");
  });
});
