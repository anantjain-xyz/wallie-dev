// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BotIdentityPanel,
  initialBotIdentityState,
  type BotIdentityState,
} from "./bot-identity-panel";

afterEach(cleanup);

function renderPanel(
  props: Partial<{
    archived: boolean;
    botName: string;
    isDefault: boolean;
    state: Partial<BotIdentityState>;
  }> = {},
) {
  const botName = props.botName ?? "Research";
  const handlers = {
    onDraftChange: vi.fn(),
    onRename: vi.fn(),
    onRequestArchive: vi.fn(),
    onUnarchive: vi.fn(),
  };
  render(
    <BotIdentityPanel
      archived={props.archived ?? false}
      botName={botName}
      isDefault={props.isDefault ?? false}
      state={{ ...initialBotIdentityState(botName), ...props.state }}
      {...handlers}
    />,
  );
  return handlers;
}

describe("BotIdentityPanel", () => {
  it("offers neither rename nor archive for the default bot", () => {
    renderPanel({ botName: "Wallie", isDefault: true });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText(/is your default bot: it keeps its name, can’t be archived/),
    ).toBeVisible();
  });

  it("renames only a changed, valid name", () => {
    const { onRename, onDraftChange } = renderPanel();
    const rename = screen.getByRole("button", { name: "Rename" });
    expect(rename).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Scout" } });
    expect(onDraftChange).toHaveBeenCalledWith("Scout");
    cleanup();
    const next = renderPanel({ state: { draft: "Scout" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(next.onRename).toHaveBeenCalledOnce();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("allows a change of case only", () => {
    const { onRename } = renderPanel({ state: { draft: "research" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(onRename).toHaveBeenCalledOnce();
  });

  it("refuses an invalid name locally", () => {
    const { onRename } = renderPanel({ state: { draft: "   " } });
    expect(screen.getByText("Give the bot a name.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(onRename).not.toHaveBeenCalled();
  });

  it("reports the server's answer", () => {
    renderPanel({ state: { draft: "Scout", renameError: "name_taken" } });
    expect(screen.getByRole("alert")).toHaveTextContent("You already have a bot with this name");
    cleanup();
    renderPanel({ state: { renamed: true } });
    expect(screen.getByRole("status")).toHaveTextContent("Renamed.");
  });

  it("asks before archiving an active bot", () => {
    const { onRequestArchive, onUnarchive } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Archive Research…" }));
    expect(onRequestArchive).toHaveBeenCalledOnce();
    expect(onUnarchive).not.toHaveBeenCalled();
  });

  it("unarchives directly and keeps the name read-only while archived", () => {
    const { onUnarchive } = renderPanel({ archived: true });
    expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unarchive Research" }));
    expect(onUnarchive).toHaveBeenCalledOnce();
  });

  it("shows archive progress and failures", () => {
    renderPanel({ state: { archiving: true } });
    expect(screen.getByRole("button", { name: /Archiving/ })).toBeDisabled();
    cleanup();
    renderPanel({ state: { archiveError: "network" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t reach the server.");
  });
});
