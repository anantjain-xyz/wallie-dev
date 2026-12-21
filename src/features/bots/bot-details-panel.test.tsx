// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { useRef, useState } from "react";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { BotDetailsPanel, type BotDetailsChange } from "./bot-details-panel";
import type { BotSummary } from "./bot-thread-contracts";

const BOT: BotSummary = {
  id: "00000000-0000-4000-8000-000000000002",
  name: "Research",
  status: "active",
  isDefault: false,
  job: "Finds prior art",
  look: "scout",
  color: "teal",
};

const usage = {
  asOf: "2026-12-20T10:00:00.000Z",
  windows: [],
  activeTurns: 0,
  latestAnswer: null,
};
const spend = {
  asOf: "2026-12-20T10:00:00.000Z",
  since: "2026-12-19T10:00:00.000Z",
  limits: { dailyLimitUsd: 5, dailyModelCalls: 2000, defaultDailyModelCalls: 2000 },
  bots: 1,
  modelCalls: 0,
  inputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
  outputTokens: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
  costUsd: { sum: null, recordedCalls: 0, notRecordedCalls: 0 },
  spendLimitReached: false,
  callLimitReached: false,
  spendRetryAt: null,
  callsRetryAt: null,
};

let fetchMock: ReturnType<typeof vi.fn>;

function stubViewport(docks: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      addEventListener: vi.fn(),
      matches: docks && query === "(min-width: 48rem)",
      media: query,
      removeEventListener: vi.fn(),
    })),
  );
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  stubViewport(true);
  vi.stubGlobal("PointerEvent", MouseEvent);
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (path.endsWith("/settings")) {
      return json({ instructions: "Be brief.", instructionsRevision: 1, usage, spend });
    }
    if (path.endsWith("/model")) return json({ model: null, revision: 0 });
    if (path.endsWith("/notes")) return json({ notes: [], limit: 30 });
    if (path.endsWith("/summary")) return json({ summary: null });
    if (path.endsWith("/archive")) {
      return json({ bot: { id: BOT.id, status: method === "POST" ? "archived" : "active" } });
    }
    if (path === "/api/model-catalog") return json({ models: [] });
    return json({ code: "not_found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-wallie-drawer-docked");
});

function Harness({
  bot = BOT,
  onChanged,
}: {
  bot?: BotSummary;
  onChanged: (c: BotDetailsChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(bot);
  const closeRef = useRef<(() => void) | null>(null);
  return (
    <OverlayProvider>
      {/* As the chat header's Details button: opens the panel, and closes it through its own close. */}
      <button
        aria-expanded={open}
        aria-label={`${current.name} details`}
        data-bot-details-trigger=""
        onClick={() => (open ? closeRef.current?.() : setOpen(true))}
        type="button"
      >
        Details
      </button>
      <BotDetailsPanel
        bot={current}
        closeRef={closeRef}
        onBotChanged={(change) => {
          onChanged(change);
          setCurrent((value) => ({ ...value, ...change }));
        }}
        onOpenChange={setOpen}
        open={open}
      />
    </OverlayProvider>
  );
}

async function openPanel(bot?: BotSummary) {
  const onChanged = vi.fn();
  render(<Harness bot={bot} onChanged={onChanged} />);
  const trigger = screen.getByRole("button", { name: `${bot?.name ?? BOT.name} details` });
  trigger.focus();
  fireEvent.click(trigger);
  const panel = await screen.findByRole("dialog", { name: /Details/u });
  return { onChanged, panel, trigger };
}

describe("BotDetailsPanel", () => {
  it("docks beside the conversation on the Profile tab", async () => {
    const { panel } = await openPanel();
    expect(panel).toHaveAttribute("data-wallie-docked-drawer");
    const profile = within(panel).getByRole("tab", { name: "Profile" });
    expect(profile).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(profile).toHaveFocus());
    expect(within(panel).getByRole("tabpanel", { name: "Profile" })).toContainElement(
      within(panel).getByLabelText("Name"),
    );
  });

  it("moves between tabs with the arrow keys and keeps each tab's content", async () => {
    const { panel } = await openPanel();
    const tabs = within(panel).getByRole("tablist");
    fireEvent.keyDown(tabs, { key: "ArrowRight" });
    const instructions = within(panel).getByRole("tab", { name: "Instructions" });
    expect(instructions).toHaveAttribute("aria-selected", "true");
    expect(instructions).toHaveFocus();
    expect(await within(panel).findByRole("textbox", { name: "Instructions" })).toHaveValue(
      "Be brief.",
    );
    expect(within(panel).getByRole("heading", { name: "Model" })).toBeInTheDocument();
    // Briefs are the default bot's alone.
    expect(within(panel).queryByRole("heading", { name: "Briefs" })).toBeNull();
    fireEvent.keyDown(tabs, { key: "End" });
    expect(within(panel).getByRole("tab", { name: "Usage" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await within(panel).findByRole("heading", { name: "Usage" })).toBeVisible();
    fireEvent.keyDown(tabs, { key: "ArrowLeft" });
    expect(within(panel).getByRole("tab", { name: "Memory" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // The Instructions tab stays mounted, hidden, with what it loaded.
    const hidden = panel.querySelector('[data-bot-details-panel="instructions"]');
    expect(hidden).not.toBeVisible();
    expect(
      fetchMock.mock.calls.filter(([path]) => String(path).endsWith("/settings")),
    ).toHaveLength(1);
  });

  it("shows briefs on the default bot's Instructions tab", async () => {
    const { panel } = await openPanel({ ...BOT, name: "Wallie", isDefault: true });
    fireEvent.click(within(panel).getByRole("tab", { name: "Instructions" }));
    expect(await within(panel).findByRole("heading", { name: "Briefs" })).toBeInTheDocument();
  });

  it("closes on Escape and gives focus back to the trigger", async () => {
    const { panel, trigger } = await openPanel();
    await waitFor(() => expect(within(panel).getByRole("tab", { name: "Profile" })).toHaveFocus());
    fireEvent.keyDown(within(panel).getByRole("tab", { name: "Profile" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("closes from the header's Details button, which keeps focus", async () => {
    const { trigger } = await openPanel();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await new Promise((done) => setTimeout(done, 0));
    expect(trigger).toHaveFocus();
  });

  it("asks before the Details button closes it over unsaved instructions", async () => {
    const { panel, trigger } = await openPanel();
    fireEvent.click(within(panel).getByRole("tab", { name: "Instructions" }));
    const box = await within(panel).findByRole("textbox", { name: "Instructions" });
    fireEvent.change(box, { target: { value: "Be kind." } });
    fireEvent.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Close without saving?" })).toBeVisible();
    expect(document.querySelector("[data-bot-details]")).toBeInTheDocument();
  });

  it("asks before closing over unsaved instructions", async () => {
    const { panel } = await openPanel();
    fireEvent.click(within(panel).getByRole("tab", { name: "Instructions" }));
    const box = await within(panel).findByRole("textbox", { name: "Instructions" });
    fireEvent.change(box, { target: { value: "Be kind." } });
    fireEvent.click(within(panel).getByRole("button", { name: "Close details" }));
    expect(await screen.findByRole("alertdialog", { name: "Close without saving?" })).toBeVisible();
    // The panel stays open under the question.
    expect(document.querySelector("[data-bot-details]")).toBeInTheDocument();
  });

  it("archives after the inline question and then offers Unarchive", async () => {
    const { onChanged, panel } = await openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Archive bot…" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ status: "archived" }));
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/bots/${BOT.id}/archive`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(await within(panel).findByRole("button", { name: "Unarchive" })).toBeInTheDocument();
    expect(within(panel).getByLabelText("Name")).toHaveAttribute("readonly");
  });

  it("is a sheet over the conversation on a narrow screen", async () => {
    stubViewport(false);
    const { panel } = await openPanel();
    expect(panel).not.toHaveAttribute("data-wallie-docked-drawer");
    expect(panel).toHaveClass("ui-dialog-sheet");
  });
});
