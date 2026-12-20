// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BOT_CREATE_INITIAL_DRAFT,
  BotCreatePanel,
  botCreateErrorField,
  type BotCreateDraft,
} from "./bot-create-panel";
import type { BotManagementErrorCode } from "./bot-management-contracts";

afterEach(cleanup);

const blank: BotCreateDraft = {
  template: "blank",
  name: "",
  job: "",
  look: "boxy",
  color: "sky",
  instructions: "",
};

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
      draft={blank}
      error={null}
      pending={false}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe("BotCreatePanel", () => {
  it("opens on the first template and previews the bot", () => {
    renderPanel({ draft: BOT_CREATE_INITIAL_DRAFT });
    expect(screen.getByLabelText("Name")).toHaveValue("Review buddy");
    expect(screen.getByLabelText("Job (optional)")).toHaveValue(
      "Briefs me on anything waiting for my review",
    );
    expect(screen.getByRole("button", { name: "Review buddy" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(document.querySelector("[data-bot-create-preview]")).toHaveAttribute(
      "data-bot-create-preview",
      "scout indigo",
    );
    expect(screen.getByRole("radio", { name: "Scout" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Indigo" })).toBeChecked();
  });

  it("fills in the whole draft from a template", () => {
    const { onChange } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Release watcher" }));
    expect(onChange).toHaveBeenCalledWith({
      template: "release",
      name: "Release watcher",
      job: "Watches release sessions and flags blockers",
      look: "sparky",
      color: "orange",
      instructions: expect.stringContaining("Release"),
    });
  });

  it("edits the name, job, look, colour and instructions", () => {
    const { onChange } = renderPanel();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Research" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, name: "Research" });
    fireEvent.change(screen.getByLabelText("Job (optional)"), {
      target: { value: "Finds prior art\nand summarises it" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      ...blank,
      job: "Finds prior art\nand summarises it",
    });
    fireEvent.click(screen.getByRole("radio", { name: "Visor" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, look: "visor" });
    fireEvent.click(screen.getByRole("radio", { name: "Pink" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, color: "pink" });
    fireEvent.change(screen.getByLabelText("Instructions (optional)"), {
      target: { value: "Be brief." },
    });
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, instructions: "Be brief." });
    expect(screen.getByText("0/80")).toBeInTheDocument();
  });

  it("chooses looks and colours with the arrow keys, as radio groups", () => {
    const { onChange } = renderPanel();
    const looks = screen.getByRole("radiogroup", { name: "Look" });
    const boxy = within(looks).getByRole("radio", { name: "Boxy" });
    expect(boxy).toHaveAttribute("tabindex", "0");
    expect(within(looks).getByRole("radio", { name: "Dot" })).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(boxy, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, look: "dot" });
    fireEvent.keyDown(boxy, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, look: "classic" });
    const colours = screen.getByRole("radiogroup", { name: "Colour" });
    fireEvent.keyDown(within(colours).getByRole("radio", { name: "Sky" }), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith({ ...blank, color: "green" });
  });

  it("does not complain about an empty name until the member tries to create", () => {
    renderPanel();
    expect(screen.queryByText("Give the bot a name.")).toBeNull();
    cleanup();
    renderPanel({ attempted: true });
    expect(screen.getByText("Give the bot a name.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
  });

  it("flags a name or job that is too long, or carries invisible characters, at once", () => {
    renderPanel({ draft: { ...blank, name: "x".repeat(81), job: "j".repeat(603) } });
    expect(screen.getByText("Use at most 80 characters.")).toBeInTheDocument();
    expect(screen.getByText("81/80")).toHaveClass("text-danger");
    expect(screen.getByText("Shorten the job by 3 characters.")).toBeInTheDocument();
    expect(screen.getByText("603/600")).toHaveClass("text-danger");
    expect(screen.getByLabelText("Job (optional)")).toHaveAttribute("aria-invalid", "true");
    cleanup();
    renderPanel({ draft: { ...blank, name: "Re\u200bsearch" } });
    expect(
      screen.getByText("Remove invisible formatting characters (such as zero-width spaces)."),
    ).toBeInTheDocument();
  });

  it("counts the job only near its limit", () => {
    renderPanel({ draft: { ...blank, job: "j".repeat(499) } });
    expect(document.querySelector("[data-bot-job-counter]")).toBeNull();
    cleanup();
    renderPanel({ draft: { ...blank, job: "j".repeat(500) } });
    expect(document.querySelector("[data-bot-job-counter]")).toHaveTextContent("500/600");
  });

  it("submits through the form and shows a refusal next to its field", () => {
    const { onSubmit } = renderPanel({
      draft: { ...blank, name: "Research" },
      error: "name_taken",
    });
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "You already have a bot with this name (it may be archived). Choose another name.",
    );
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(/already have a bot/u);
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    cleanup();
    renderPanel({ draft: { ...blank, name: "Research" }, error: "invalid_job" });
    expect(screen.getByLabelText("Job (optional)")).toHaveAccessibleDescription(
      /Describe the job in at most 600 characters/u,
    );
    cleanup();
    renderPanel({ draft: { ...blank, name: "Research" }, error: "limit_reached" });
    expect(screen.getByRole("alert")).toHaveTextContent(/at most 10 active bots/u);
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
  });

  it("maps each refusal to the field it is about", () => {
    expect(botCreateErrorField("name_taken")).toBe("name");
    expect(botCreateErrorField("invalid_name")).toBe("name");
    expect(botCreateErrorField("invalid_job")).toBe("job");
    expect(botCreateErrorField("invalid_look")).toBe("look");
    expect(botCreateErrorField("invalid_color")).toBe("look");
    expect(botCreateErrorField("invalid_instructions")).toBe("instructions");
    expect(botCreateErrorField("total_limit_reached")).toBeNull();
    expect(botCreateErrorField("network")).toBeNull();
  });

  it("creates with Ctrl+Enter or Cmd+Enter", () => {
    const { onSubmit } = renderPanel({ draft: { ...blank, name: "Research" } });
    fireEvent.keyDown(screen.getByLabelText("Job (optional)"), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter", metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("locks the form while creating", () => {
    const { onSubmit } = renderPanel({ draft: { ...blank, name: "Research" }, pending: true });
    expect(screen.getByLabelText("Name")).toBeDisabled();
    expect(screen.getByLabelText("Job (optional)")).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Boxy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Release watcher" })).toBeDisabled();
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
