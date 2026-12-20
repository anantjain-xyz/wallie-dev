// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { BotCreateDialog } from "./bot-create-dialog";

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

const BOT_ID = "00000000-0000-4000-8000-000000000002";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  push.mockClear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const created = () =>
  new Response(
    JSON.stringify({
      bot: {
        id: BOT_ID,
        name: "Research",
        isDefault: false,
        status: "active",
        unread: 0,
        lastActivityAt: null,
      },
    }),
    { status: 200 },
  );

function renderDialog() {
  const onCreated = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <OverlayProvider>
      <BotCreateDialog
        activeCount={2}
        onCreated={onCreated}
        onOpenChange={onOpenChange}
        open
        workspaceId="00000000-0000-4000-8000-0000000000aa"
        workspaceSlug="acme"
      />
    </OverlayProvider>,
  );
  return { onCreated, onOpenChange };
}

const sentBody = (call: number) =>
  JSON.parse(fetchMock.mock.calls[call]![1].body as string) as Record<string, string>;

describe("BotCreateDialog", () => {
  it("creates the bot and opens its conversation", async () => {
    fetchMock.mockResolvedValue(created());
    const { onCreated, onOpenChange } = renderDialog();
    expect(screen.getByRole("dialog", { name: "New bot" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Research " } });
    fireEvent.change(screen.getByLabelText("Instructions (optional)"), {
      target: { value: "Be brief." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/w/acme/wallie/${BOT_ID}`));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bots",
      expect.objectContaining({ method: "POST" }),
    );
    expect(sentBody(0)).toMatchObject({
      workspaceId: "00000000-0000-4000-8000-0000000000aa",
      name: " Research ",
      instructions: "Be brief.",
    });
    expect(onCreated).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not send an invalid name", () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("Give the bot a name.")).toBeVisible();
  });

  it("resends the same request id after a lost answer, and a new one after an edit", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    renderDialog();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Research" } });
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    expect(await screen.findByText(/Couldn’t reach the server\./)).toHaveAttribute("role", "alert");
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "name_taken" }), { status: 409 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    expect(await screen.findByText(/You already have a bot/)).toHaveAttribute("role", "alert");
    expect(sentBody(1).requestId).toBe(sentBody(0).requestId);

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Scout" } });
    fetchMock.mockResolvedValueOnce(created());
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(sentBody(2).requestId).not.toBe(sentBody(0).requestId);
  });
});
