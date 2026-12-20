// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { initialBotProfileState, type BotProfileState } from "./bot-profile-state";
import { BotProfileTab, initialBotArchiveState, type BotArchiveState } from "./bot-profile-tab";
import type { BotSummary } from "./bot-thread-contracts";

afterEach(cleanup);

const BOT: BotSummary = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Research",
  status: "active",
  isDefault: false,
  job: "Finds prior art",
  look: "scout",
  color: "teal",
};

function renderTab({
  archive = {},
  bot = BOT,
  state = {},
}: {
  archive?: Partial<BotArchiveState>;
  bot?: BotSummary;
  state?: Partial<BotProfileState>;
} = {}) {
  const editor = {
    state: { ...initialBotProfileState(bot), ...state },
    editName: vi.fn(),
    editJob: vi.fn(),
    commitName: vi.fn(async () => undefined),
    commitJob: vi.fn(async () => undefined),
    chooseLook: vi.fn(),
    chooseColor: vi.fn(),
  };
  const handlers = {
    onArchive: vi.fn(),
    onAskArchive: vi.fn(),
    onCancelArchive: vi.fn(),
    onUnarchive: vi.fn(),
  };
  const view = render(
    <BotProfileTab
      archive={{ ...initialBotArchiveState, ...archive }}
      bot={bot}
      editor={editor}
      {...handlers}
    />,
  );
  return { ...handlers, editor, view };
}

describe("BotProfileTab", () => {
  it("edits a custom bot's name and job and saves each as the member leaves it", () => {
    const { editor } = renderTab();
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Scout" } });
    expect(editor.editName).toHaveBeenCalledWith("Scout");
    fireEvent.blur(name);
    expect(editor.commitName).toHaveBeenCalledOnce();
    fireEvent.keyDown(name, { key: "Enter" });
    expect(editor.commitName).toHaveBeenCalledTimes(2);
    // Enter that confirms composed characters (an IME) is not a save.
    expect(fireEvent.keyDown(name, { key: "Enter", isComposing: true })).toBe(true);
    expect(editor.commitName).toHaveBeenCalledTimes(2);
    const job = screen.getByLabelText("Job");
    expect(job).toHaveValue("Finds prior art");
    fireEvent.change(job, { target: { value: "Line one\nLine two" } });
    expect(editor.editJob).toHaveBeenCalledWith("Line one\nLine two");
    // Enter is a new line in the job; Ctrl+Enter saves it.
    fireEvent.keyDown(job, { key: "Enter" });
    expect(editor.commitJob).not.toHaveBeenCalled();
    fireEvent.keyDown(job, { key: "Enter", ctrlKey: true });
    fireEvent.blur(job);
    expect(editor.commitJob).toHaveBeenCalledTimes(2);
  });

  it("picks a look and a colour", () => {
    const { editor } = renderTab();
    expect(screen.getByRole("radio", { name: "Scout" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Visor" }));
    expect(editor.chooseLook).toHaveBeenCalledWith("visor");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Teal" }), { key: "ArrowRight" });
    expect(editor.chooseColor).toHaveBeenCalledWith("amber");
  });

  it("says what saved, what is saving and what was refused, next to the field", () => {
    renderTab({
      state: {
        name: "Wallie",
        status: {
          name: { phase: "failed", error: "name_taken" },
          job: { phase: "saving" },
          appearance: { phase: "saved" },
        },
      },
    });
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(/already have a bot/u);
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Job")).toHaveAccessibleDescription("Saving…");
    expect(
      document.querySelector("[data-bot-profile-look] [data-bot-profile-saved]"),
    ).not.toBeNull();
  });

  it("flags an empty name once tried and a job over the limit", () => {
    renderTab({ state: { name: "", nameTried: true, job: "j".repeat(605) } });
    expect(screen.getByText("Give the bot a name.")).toBeInTheDocument();
    expect(screen.getByText("Shorten the job by 5 characters.")).toBeInTheDocument();
    expect(screen.getByText("605/600")).toBeInTheDocument();
  });

  it("keeps the default bot's name, look and colour, and offers no archive", () => {
    const wallie = {
      ...BOT,
      name: "Wallie",
      isDefault: true,
      look: "classic",
      color: "indigo",
    } as const;
    const { editor } = renderTab({ bot: wallie });
    expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(/your default bot/u);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("button", { name: /Archive/u })).toBeNull();
    fireEvent.change(screen.getByLabelText("Job"), { target: { value: "Watches reviews" } });
    expect(editor.editJob).toHaveBeenCalledWith("Watches reviews");
  });

  it("asks inline before archiving and hands focus back on cancel", () => {
    const first = renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Archive bot…" }));
    expect(first.onAskArchive).toHaveBeenCalledOnce();
    cleanup();
    const asking = renderTab({ archive: { confirming: true } });
    expect(screen.getByRole("group", { name: "Archive Research?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(asking.onArchive).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(asking.onCancelArchive).toHaveBeenCalledOnce();
    asking.view.rerender(
      <BotProfileTab
        archive={initialBotArchiveState}
        bot={BOT}
        editor={asking.editor}
        onArchive={asking.onArchive}
        onAskArchive={asking.onAskArchive}
        onCancelArchive={asking.onCancelArchive}
        onUnarchive={asking.onUnarchive}
      />,
    );
    expect(screen.getByRole("button", { name: "Archive bot…" })).toHaveFocus();
  });

  it("shows an archive that failed and one in flight", () => {
    renderTab({ archive: { confirming: true, error: "network" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/Couldn’t reach the server/u);
    cleanup();
    renderTab({ archive: { confirming: true, pending: true } });
    expect(screen.getByRole("button", { name: /Archiving/u })).toBeDisabled();
  });

  it("is read-only when archived and offers Unarchive", () => {
    const { onUnarchive } = renderTab({ bot: { ...BOT, status: "archived" } });
    expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Job")).toHaveAttribute("readonly");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(onUnarchive).toHaveBeenCalledOnce();
  });
});
