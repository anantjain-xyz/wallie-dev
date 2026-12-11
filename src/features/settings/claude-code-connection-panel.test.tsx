// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClaudeCodeConnectionPanel } from "@/features/settings/claude-code-connection-panel";

const KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz";
const disconnected = { checkedAt: "2099-01-01T00:00:00.000Z", connected: false };
const connected = {
  checkedAt: "2099-01-01T00:00:00.000Z",
  connected: true,
  credentialTag: "tag-1",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });
}

function verification(status: string, message: string, retryable = false) {
  return { checkedAt: "2099-01-01T00:00:01.000Z", message, retryable, status };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function saveKey() {
  await userEvent.type(screen.getByLabelText("Anthropic API key"), KEY);
  await userEvent.click(screen.getByRole("button", { name: "Save API key" }));
}

describe("ClaudeCodeConnectionPanel key verification", () => {
  it("confirms a key the provider accepted", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      json({
        ...connected,
        verification: verification("verified", "Anthropic accepted this key."),
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<ClaudeCodeConnectionPanel initialStatus={disconnected} />);

    await saveKey();

    expect(await screen.findByText("Anthropic accepted this key.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test key" })).toBeEnabled();
  });

  it("shows the rejection inline and keeps the form when the provider refuses the key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json(
          {
            error: "Anthropic rejected this key. Check that you copied the whole key.",
            verification: verification("rejected", "Anthropic rejected this key."),
          },
          422,
        ),
      ),
    );
    render(<ClaudeCodeConnectionPanel initialStatus={disconnected} />);

    await saveKey();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Anthropic rejected this key. Check that you copied the whole key.",
    );
    expect(screen.getByText("No key saved")).toBeInTheDocument();
  });

  it("says the key was saved but not verified when the provider could not be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json({
          ...connected,
          verification: verification("unverifiable", "Wallie couldn’t reach Anthropic.", true),
        }),
      ),
    );
    render(<ClaudeCodeConnectionPanel initialStatus={disconnected} />);

    await saveKey();

    expect(
      await screen.findByText(
        "Saved, but not verified. Wallie couldn’t reach Anthropic. Use Test key to try again.",
      ),
    ).toBeInTheDocument();
  });

  it("re-tests the saved key on the server without sending a key", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        json({ verification: verification("rejected", "Anthropic rejected this key.") }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<ClaudeCodeConnectionPanel initialStatus={connected} />);

    await userEvent.click(screen.getByRole("button", { name: "Test key" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Anthropic rejected this key. Replace the key to keep using personal access.",
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/provider-access/verify",
      expect.objectContaining({
        body: JSON.stringify({ provider: "claude-code" }),
        method: "POST",
      }),
    );
  });
});
