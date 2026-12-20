// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BotCreatePanel, type BotCreateDraft } from "./bot-create-panel";
import type { BotManagementErrorCode } from "./bot-management-contracts";

afterEach(cleanup);

function renderPanel(
  props: Partial<{
    activeCount: number;
    attempted: boolean;
    draft: BotCreateDraft;
    error: BotManagementErrorCode | null;
    pending: boolean;
  }> = {},
) {
  const handlers = { onCancel: vi.fn(), onChange: vi.fn(), onSubmit: vi.fn() };
  render(
    <BotCreatePanel
      activeCount={1}
      attempted={false}
      draft={{ name: "", instructions: "" }}
      error={null}
      pending={false}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe("BotCreatePanel", () => {
  it("asks for a name and optional instructions", () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Research" } });
    expect(onChange).toHaveBeenCalledWith({ name: "Research", instructions: "" });
    fireEvent.change(screen.getByLabelText("Instructions (optional)"), {
      target: { value: "Be brief." },
    });
    expect(onChange).toHaveBeenLastCalledWith({ name: "", instructions: "Be brief." });
    expect(screen.getByText("0/80")).toBeInTheDocument();
  });

  it("does not complain about an empty name until the member tries to create", () => {
    renderPanel();
    expect(screen.queryByText("Give the bot a name.")).toBeNull();
    cleanup();
    renderPanel({ attempted: true });
    expect(screen.getByText("Give the bot a name.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
  });

  it("flags a name that is too long or carries invisible characters at once", () => {
    renderPanel({ draft: { name: "x".repeat(81), instructions: "" } });
    expect(screen.getByText("Use at most 80 characters.")).toBeInTheDocument();
    expect(screen.getByText("81/80")).toHaveClass("text-danger");
    cleanup();
    renderPanel({ draft: { name: "Re\u200bsearch", instructions: "" } });
    expect(
      screen.getByText("Remove invisible formatting characters (such as zero-width spaces)."),
    ).toBeInTheDocument();
  });

  it("submits through the form and shows the server's refusal", () => {
    const { onSubmit } = renderPanel({
      draft: { name: "Research", instructions: "" },
      error: "name_taken",
    });
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You already have a bot with this name (it may be archived). Choose another name.",
    );
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
  });

  it("locks the form while creating", () => {
    const { onSubmit } = renderPanel({
      draft: { name: "Research", instructions: "" },
      pending: true,
    });
    expect(screen.getByLabelText("Name")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("button", { name: /Creating/ }).closest("form")!);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("explains the cap instead of asking at 10 active bots", () => {
    const { onCancel } = renderPanel({ activeCount: 10 });
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("You have 10 active bots");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
