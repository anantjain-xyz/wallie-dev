// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { botBriefsErrorFromResponse } from "./bot-briefs-contracts";
import { BotBriefsSection } from "./bot-briefs-section";

const botId = "b0760000-0000-4000-8000-000000000701";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const briefs = (enabled: boolean, revision: number, queued = 3) =>
  Response.json({ enabled, revision, lastDay: { queued, cap: 20 } });

describe("BotBriefsSection", () => {
  it("reads the switch, off by default, with the briefs of the last 24 hours", async () => {
    fetchMock.mockResolvedValueOnce(briefs(false, 0));
    render(<BotBriefsSection botId={botId} botName="Wallie" />);
    const toggle = await screen.findByRole("switch", { name: "Brief me when a session needs me" });
    expect(toggle).not.toBeChecked();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/bots/${botId}/briefs`,
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(screen.getByText("3 of 20 briefs in the last 24 hours.")).toBeInTheDocument();
    expect(screen.getByText(/never approves, answers or retries anything/u)).toBeInTheDocument();
  });

  it("turns briefs on with the revision it read", async () => {
    fetchMock
      .mockResolvedValueOnce(briefs(false, 4))
      .mockResolvedValueOnce(Response.json({ enabled: true, revision: 5, canceledTurns: 0 }));
    render(<BotBriefsSection botId={botId} botName="Wallie" />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
    const [, init] = fetchMock.mock.calls[1]!;
    expect(init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(init!.body as string)).toEqual({ enabled: true, expectedRevision: 4 });
  });

  it("explains a stale change and shows the stored value again", async () => {
    fetchMock
      .mockResolvedValueOnce(briefs(false, 1))
      .mockResolvedValueOnce(Response.json({ code: "stale" }, { status: 409 }))
      .mockResolvedValueOnce(briefs(true, 2));
    render(<BotBriefsSection botId={botId} botName="Wallie" />);
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed in another tab/u);
    await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
  });

  it("reads failures by code, status and rate limit", () => {
    expect(botBriefsErrorFromResponse(409, { code: "not_default_bot" })).toBe("not_default_bot");
    expect(botBriefsErrorFromResponse(429, null)).toBe("rate_limited");
    expect(botBriefsErrorFromResponse(404, null)).toBe("not_found");
    expect(botBriefsErrorFromResponse(500, { code: "nonsense" })).toBe("server");
  });
});
