// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { LandingPage } from "@/components/landing/landing-page";

afterEach(cleanup);

describe("the fictional factory tour", () => {
  it("lets the keyboard move between stations with visible selection and an announcement", async () => {
    const user = userEvent.setup();
    render(<LandingPage />);

    const stations = within(screen.getByRole("group", { name: "Session stations" }));
    const intake = stations.getByRole("button", { name: "Intake" });
    const plan = stations.getByRole("button", { name: "Plan" });
    const dispatch = stations.getByRole("button", { name: "Dispatch" });
    const line = within(
      screen.getByRole("region", { name: "Add CSV export to the invoices page." }),
    );

    intake.focus();
    await user.keyboard("{ArrowRight}");
    expect(plan).toHaveFocus();
    expect(plan).toHaveAttribute("aria-pressed", "true");
    expect(intake).toHaveAttribute("aria-pressed", "false");
    expect(line.getByRole("heading", { name: "A plan for the export." })).toBeVisible();
    expect(line.getByRole("status")).toHaveTextContent("WEB-585 at Plan.");

    await user.keyboard("{End}");
    expect(dispatch).toHaveFocus();
    expect(dispatch).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Home}{ArrowLeft}");
    expect(dispatch).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(intake).toHaveFocus();
    expect(line.getByRole("heading", { name: "An issue becomes a session." })).toBeVisible();
  });

  it("reruns Build with feedback, approves only the new version and starts over", async () => {
    const user = userEvent.setup();
    render(<LandingPage />);
    const line = within(
      screen.getByRole("region", { name: "Add CSV export to the invoices page." }),
    );
    const status = line.getByRole("status");

    const openPlan = line.getByRole("button", { name: "Open Plan" });
    openPlan.focus();
    await user.keyboard("{Enter}");
    expect(line.getByRole("heading", { name: "A plan for the export." })).toHaveFocus();
    expect(line.getByText("Approve the plan to start Build.")).toBeVisible();
    await user.click(line.getByRole("button", { name: "Approve plan" }));
    expect(line.getByRole("heading", { name: "It exports every invoice." })).toHaveFocus();
    expect(status).toHaveTextContent("Plan approved. WEB-585 is at Build.");
    expect(line.getByText("Export only the invoices I’ve filtered.")).toBeVisible();
    expect(line.getByText("rows = invoices.all()")).toBeVisible();
    expect(line.queryByRole("button", { name: "Approve Build v2" })).not.toBeInTheDocument();
    expect(line.queryByRole("group", { name: "Build artifact versions" })).not.toBeInTheDocument();
    expect(line.queryByText(/check evidence/)).not.toBeInTheDocument();

    await user.click(line.getByRole("button", { name: "Request changes" }));
    expect(line.getByRole("heading", { name: "Now it exports what you see." })).toHaveFocus();
    expect(status).toHaveTextContent(
      "Build reran with your feedback. Version 2 is ready for review.",
    );
    expect(line.getByText("rows = invoices.where(filters)")).toBeVisible();
    expect(line.getByText("Version 2 is ready.")).toBeVisible();
    expect(line.queryByRole("button", { name: "Request changes" })).not.toBeInTheDocument();

    await user.click(line.getByRole("button", { name: "Approve Build v2" }));
    expect(status).toHaveTextContent("Build v2 approved.");
    expect(line.getByText("Build v2 is approved.")).toBeVisible();
    expect(line.queryByRole("button", { name: "Approve Build v2" })).not.toBeInTheDocument();
    const dispatch = line.getByRole("button", { name: "Open Dispatch" });
    expect(dispatch).toHaveFocus();

    await user.click(dispatch);
    expect(
      line.getByRole("heading", { name: "The change lands in a pull request." }),
    ).toHaveFocus();
    expect(
      line.getByText("Wallie opens a pull request on your repo with the approved code."),
    ).toBeVisible();
    await user.click(line.getByRole("button", { name: "Start over" }));
    expect(line.getByRole("heading", { name: "An issue becomes a session." })).toHaveFocus();
    expect(status).toHaveTextContent("WEB-585 at Intake.");
    await user.click(line.getByRole("button", { name: "Build" }));
    expect(
      line.getByRole("heading", { name: "Build starts after the plan is approved." }),
    ).toBeVisible();
    expect(line.queryByRole("button", { name: "Request changes" })).not.toBeInTheDocument();
    await user.click(line.getByRole("button", { name: "Go to Plan" }));
    expect(line.getByRole("heading", { name: "A plan for the export." })).toHaveFocus();
    await user.click(line.getByRole("button", { name: "Approve plan" }));
    expect(line.getByRole("heading", { name: "It exports every invoice." })).toHaveFocus();
    expect(line.getByRole("button", { name: "Request changes" })).toBeVisible();
  });

  it("gives every station the same right column: an eyebrow, one sentence and one button", async () => {
    const user = userEvent.setup();
    render(<LandingPage />);
    const line = within(
      screen.getByRole("region", { name: "Add CSV export to the invoices page." }),
    );
    const sides: string[][] = [];
    const recordVisibleSide = () => {
      const panel = Array.from(document.querySelectorAll<HTMLElement>('[id^="station-"]')).find(
        (element) => !element.hidden,
      );
      const side = panel?.lastElementChild;
      expect(side?.querySelectorAll("button")).toHaveLength(1);
      expect(side?.querySelector("blockquote, details")).toBeNull();
      sides.push(Array.from(side?.children ?? [], (child) => child.tagName));
    };

    recordVisibleSide();
    await user.click(line.getByRole("button", { name: "Build" }));
    recordVisibleSide();
    await user.click(line.getByRole("button", { name: "Go to Plan" }));
    recordVisibleSide();
    for (const action of ["Approve plan", "Request changes", "Approve Build v2", "Open Dispatch"]) {
      await user.click(line.getByRole("button", { name: action }));
      recordVisibleSide();
    }
    expect(sides).toHaveLength(7);
    for (const side of sides) expect(side).toEqual(["P", "P", "BUTTON"]);
  });

  it("lets the reader compare fictional admissions without changing the current run", async () => {
    const user = userEvent.setup();
    render(<LandingPage />);

    const receipt = within(screen.getByRole("group", { name: "Admission receipt" }));
    const before = receipt.getByRole("button", { name: "Before adoption" });
    const after = receipt.getByRole("button", { name: "After adoption" });
    const status = receipt.getByRole("status");
    const current = receipt.getByText("Already started", { exact: false }).parentElement;
    const next = receipt.getByText("Next start", { exact: false }).parentElement;
    expect(after).toHaveAttribute("aria-pressed", "true");
    expect(current).toHaveTextContent(/WO–024\s*R07/);
    expect(next).toHaveTextContent(/WO–025\s*R08/);

    before.focus();
    await user.keyboard(" ");
    expect(before).toHaveAttribute("aria-pressed", "true");
    expect(status).toHaveTextContent("Before adoption / R07 still active");
    expect(current).toHaveTextContent(/WO–024\s*R07/);
    expect(next).toHaveTextContent(/WO–025\s*R07/);

    await user.keyboard("{ArrowRight}");
    expect(after).toHaveFocus();
    expect(after).toHaveAttribute("aria-pressed", "true");
    expect(status).toHaveTextContent(/After a workspace owner or admin adopts.*025 uses R08/);
    expect(current).toHaveTextContent(/WO–024\s*R07/);
    expect(next).toHaveTextContent(/WO–025\s*R08/);
    expect(screen.getByText("Linear issue / WEB-585")).toBeVisible();
    const recipe = within(screen.getByRole("figure", { name: "Release CLI" }));
    expect(recipe.getByText("R07", { exact: true })).toBeVisible();
    expect(recipe.getByText("Published", { exact: true })).toBeVisible();
  });
});
