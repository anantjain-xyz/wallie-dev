// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { SessionOptionsDisclosure } from "@/features/sessions/session-options-disclosure";

afterEach(cleanup);

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <SessionOptionsDisclosure
      id="session-options"
      onOpenChange={setOpen}
      open={open}
      summary="acme/web · All 2 stages"
    >
      <label>
        Repository
        <input />
      </label>
    </SessionOptionsDisclosure>
  );
}

describe("SessionOptionsDisclosure", () => {
  it("collapses the settings on phones behind a toggle that names the current choices", async () => {
    render(<Harness />);
    const toggle = screen.getByRole("button", { name: /Options/ });
    const region = document.getElementById("session-options");

    expect(toggle).toHaveTextContent("acme/web · All 2 stages");
    expect(toggle).toHaveAttribute("aria-controls", "session-options");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // The toggle exists only below `sm`; at `sm` and up the settings always show.
    expect(toggle).toHaveClass("sm:hidden");
    expect(region).toHaveClass("max-sm:hidden");
    expect(region).not.toHaveClass("hidden");

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(region).not.toHaveClass("max-sm:hidden");
    expect(screen.getByLabelText("Repository")).toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("shows the settings without a toggle until they can be summarized", () => {
    render(
      <SessionOptionsDisclosure
        collapsible={false}
        id="session-options"
        onOpenChange={() => {}}
        open={false}
        summary=""
      >
        <p>Loading session options…</p>
      </SessionOptionsDisclosure>,
    );
    expect(screen.queryByRole("button", { name: /Options/ })).toBeNull();
    expect(document.getElementById("session-options")).not.toHaveClass("max-sm:hidden");
  });
});
