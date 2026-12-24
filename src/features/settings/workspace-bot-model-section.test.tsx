// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readWorkspaceBotModel,
  workspaceBotModelErrorFromResponse,
} from "@/features/settings/bot-model-workspace-contracts";
import { primeProviderModelCatalogFixture } from "@/features/settings/model-catalog-picker";
import type { ProviderModelCatalogEntry } from "@/lib/agent-config/provider-model-catalog";

import { WorkspaceBotModelSection } from "./workspace-bot-model-section";

const workspaceId = "b0780000-0000-4000-8000-000000000001";
const fetchMock = vi.fn<typeof fetch>();

const entry = (
  id: string,
  overrides: Partial<ProviderModelCatalogEntry> = {},
): ProviderModelCatalogEntry => ({
  id: `openrouter/${id}`,
  name: id,
  contextLength: 200_000,
  inputPerMillion: 3,
  outputPerMillion: 15,
  foremanCapable: true,
  toolCalling: true,
  delisted: false,
  ...overrides,
});
const catalog = [
  entry("anthropic/claude-opus-5.5", {
    name: "Anthropic: Claude Opus 5.5",
    inputPerMillion: 5,
    outputPerMillion: 25,
  }),
  entry("openai/gpt-6.2-sol", { name: "OpenAI: GPT-6.2 Sol" }),
  entry("acme/chat-only", { toolCalling: false }),
  entry("acme/retired", { delisted: true }),
];

const answer = (model: string | null, revision: number, canManage = true, status = 200) =>
  Response.json({ botModel: { model, revision, updatedAt: null, canManage } }, { status });
const failure = (code: string, status: number) => Response.json({ code }, { status });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  primeProviderModelCatalogFixture(catalog);
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const section = () => render(<WorkspaceBotModelSection workspaceId={workspaceId} />);

describe("WorkspaceBotModelSection", () => {
  it("shows Wallie's default to an owner, with a way to change it", async () => {
    fetchMock.mockResolvedValueOnce(answer(null, 0));
    section();
    expect(await screen.findByText("Wallie’s default")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/bot-model`,
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(screen.getByRole("button", { name: "Change model" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Bot model" })).toBeInTheDocument();
  });

  it("names a chosen default with its price, read only for a member", async () => {
    fetchMock.mockResolvedValueOnce(answer("anthropic/claude-opus-5.5", 2, false));
    section();
    expect(await screen.findByText("anthropic/claude-opus-5.5")).toBeInTheDocument();
    expect(
      await screen.findByText("Anthropic: Claude Opus 5.5 · $5 in / $25 out per M · 200K context"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change model" })).not.toBeInTheDocument();
    expect(screen.getByText(/Only workspace owners and admins can change/u)).toBeInTheDocument();
  });

  it("offers Wallie's default and only listed models that call tools", async () => {
    fetchMock.mockResolvedValueOnce(answer(null, 0));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    expect(screen.getByRole("button", { name: /Wallie’s default/u })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const list = await screen.findByRole("list", { name: "OpenRouter models" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      expect.stringContaining("anthropic/claude-opus-5.5"),
      expect.stringContaining("openai/gpt-6.2-sol"),
    ]);
    expect(screen.getByRole("button", { name: "Save model" })).toBeDisabled();
  });

  it("saves the picked model with the revision it read, and says it is saved", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(null, 4))
      .mockResolvedValueOnce(answer("openai/gpt-6.2-sol", 5));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    await waitFor(() => expect(screen.getByText(/Bot model saved/u)).toBeInTheDocument());
    expect(screen.getByText("openai/gpt-6.2-sol")).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[1]!;
    expect(init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(init!.body as string)).toEqual({
      model: "openai/gpt-6.2-sol",
      expectedRevision: 4,
    });
  });

  it("clears the default with null", async () => {
    fetchMock
      .mockResolvedValueOnce(answer("openai/gpt-6.2-sol", 1))
      .mockResolvedValueOnce(answer(null, 2));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(screen.getByRole("button", { name: /Wallie’s default/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByText(/answer with Wallie’s default/u)).toBeInTheDocument();
    expect(JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)).toEqual({
      model: null,
      expectedRevision: 1,
    });
  });

  it("keeps the picker open with the reason when the model is refused", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(null, 0))
      .mockResolvedValueOnce(failure("invalid_model", 422));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/can’t run a bot/u);
    expect(screen.getByRole("button", { name: "Save model" })).toBeEnabled();
  });

  it("explains a stale save and shows the stored model again", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(null, 1))
      .mockResolvedValueOnce(failure("stale", 409))
      .mockResolvedValueOnce(answer("anthropic/claude-opus-5.5", 2));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    // The picker lists the stored model too; wait for the summary that names it.
    await waitFor(() =>
      expect(
        document.querySelector('[data-workspace-bot-model-current="anthropic/claude-opus-5.5"]'),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole("list", { name: "OpenRouter models" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/someone else changed the bot model/u);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("explains a save refused for a role lost meanwhile", async () => {
    fetchMock
      .mockResolvedValueOnce(answer(null, 0))
      .mockResolvedValueOnce(failure("forbidden", 403));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Only workspace owners and admins/u);
  });

  it("warns when OpenRouter dropped the default", async () => {
    fetchMock.mockResolvedValueOnce(answer("acme/retired", 1));
    section();
    expect(
      await screen.findByText(/OpenRouter no longer lists acme\/retired/u),
    ).toBeInTheDocument();
  });

  it("offers to load again after a failed read", async () => {
    fetchMock.mockResolvedValueOnce(failure("server", 500)).mockResolvedValueOnce(answer(null, 0));
    section();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t load the bot model/u);
    fireEvent.click(screen.getByRole("button", { name: "Retry loading" }));
    expect(await screen.findByText("Wallie’s default")).toBeInTheDocument();
  });
});

describe("workspace bot model contracts", () => {
  it("reads failures by code, then by status", () => {
    expect(workspaceBotModelErrorFromResponse(409, { code: "stale" })).toBe("stale");
    expect(workspaceBotModelErrorFromResponse(429, null)).toBe("rate_limited");
    expect(workspaceBotModelErrorFromResponse(401, {})).toBe("unauthenticated");
    expect(workspaceBotModelErrorFromResponse(403, {})).toBe("forbidden");
    expect(workspaceBotModelErrorFromResponse(404, { code: "unknown" })).toBe("not_found");
    expect(workspaceBotModelErrorFromResponse(502, null)).toBe("server");
  });

  it("reads only a well-formed answer", () => {
    const botModel = { model: "openai/gpt-6.2-sol", revision: 1, updatedAt: null, canManage: true };
    expect(readWorkspaceBotModel({ botModel })).toEqual(botModel);
    expect(readWorkspaceBotModel({ botModel: { ...botModel, model: "Not A Model" } })).toBeNull();
    expect(readWorkspaceBotModel({ botModel: { ...botModel, extra: 1 } })).toBeNull();
    expect(readWorkspaceBotModel(null)).toBeNull();
  });
});
