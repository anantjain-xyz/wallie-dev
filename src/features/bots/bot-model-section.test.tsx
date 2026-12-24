// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { primeProviderModelCatalogFixture } from "@/features/settings/model-catalog-picker";
import type { ProviderModelCatalogEntry } from "@/lib/agent-config/provider-model-catalog";

import {
  botModelCatalogId,
  botModelErrorFromResponse,
  botModelOfCatalogId,
} from "./bot-model-contracts";
import { botModelWarning } from "./bot-model-picker";
import { BotModelSection } from "./bot-model-section";

const botId = "b0770000-0000-4000-8000-000000000701";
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

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  primeProviderModelCatalogFixture(catalog);
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const stored = (model: string | null, revision: number, workspaceDefault: string | null = null) =>
  Response.json({ model, revision, workspaceDefault });
const saved = (model: string | null, revision: number) => Response.json({ model, revision });
const section = (archived = false) =>
  render(<BotModelSection archived={archived} botId={botId} botName="Wallie" />);

describe("BotModelSection", () => {
  it("shows a bot that follows the default, without loading the catalog", async () => {
    fetchMock.mockResolvedValueOnce(stored(null, 0));
    section();
    expect(await screen.findByText("Wallie’s default")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/bots/${botId}/model`,
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(screen.getByRole("button", { name: "Change model" })).toBeEnabled();
    expect(screen.getByText(/workspace’s OpenRouter key pays/u)).toBeInTheDocument();
  });

  it("names a chosen model with its price from the catalog", async () => {
    fetchMock.mockResolvedValueOnce(stored("anthropic/claude-opus-5.5", 2));
    section();
    expect(await screen.findByText("anthropic/claude-opus-5.5")).toBeInTheDocument();
    expect(
      await screen.findByText("Anthropic: Claude Opus 5.5 · $5 in / $25 out per M · 200K context"),
    ).toBeInTheDocument();
  });

  it("offers the default and only listed models that call tools", async () => {
    fetchMock.mockResolvedValueOnce(stored(null, 0));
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

  it("filters the list by id or name", async () => {
    fetchMock.mockResolvedValueOnce(stored(null, 0));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "sol openai" } });
    const list = screen.getByRole("list", { name: "OpenRouter models" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText("1 model.")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
    expect(screen.getByText("No models match.")).toBeInTheDocument();
  });

  it("saves the picked model with the revision it read", async () => {
    fetchMock
      .mockResolvedValueOnce(stored(null, 4))
      .mockResolvedValueOnce(stored("openai/gpt-6.2-sol", 5));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Change model" })).toBeInTheDocument(),
    );
    expect(screen.getByText("openai/gpt-6.2-sol")).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[1]!;
    expect(init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(init!.body as string)).toEqual({
      model: "openai/gpt-6.2-sol",
      expectedRevision: 4,
    });
  });

  it("goes back to the default with null", async () => {
    fetchMock
      .mockResolvedValueOnce(stored("openai/gpt-6.2-sol", 1))
      .mockResolvedValueOnce(stored(null, 2));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(screen.getByRole("button", { name: /Wallie’s default/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByText(/The model this Wallie deployment runs bots on\. Usage/u));
    expect(JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)).toEqual({
      model: null,
      expectedRevision: 1,
    });
  });

  it("keeps the picker open when the save is refused", async () => {
    fetchMock
      .mockResolvedValueOnce(stored(null, 0))
      .mockResolvedValueOnce(Response.json({ code: "invalid_model" }, { status: 422 }));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/can’t run a bot/u);
    expect(screen.getByRole("button", { name: "Save model" })).toBeEnabled();
  });

  it("explains a stale change and shows the stored model again", async () => {
    fetchMock
      .mockResolvedValueOnce(stored(null, 1))
      .mockResolvedValueOnce(Response.json({ code: "stale" }, { status: 409 }))
      .mockResolvedValueOnce(stored("anthropic/claude-opus-5.5", 2));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed in another tab/u);
    expect(await screen.findByText("anthropic/claude-opus-5.5")).toBeInTheDocument();
  });

  it("cancels without saving", async () => {
    fetchMock.mockResolvedValueOnce(stored(null, 0));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(await screen.findByRole("button", { name: /openai\/gpt-6\.2-sol/u }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Wallie’s default")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("warns when OpenRouter dropped the saved model", async () => {
    fetchMock.mockResolvedValueOnce(stored("acme/retired", 1));
    section();
    expect(
      await screen.findByText(/OpenRouter no longer lists acme\/retired/u),
    ).toBeInTheDocument();
  });

  it("shows an archived bot's model without a way to change it", async () => {
    fetchMock.mockResolvedValueOnce(stored("openai/gpt-6.2-sol", 1));
    section(true);
    expect(await screen.findByText("openai/gpt-6.2-sol")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Change model" })).not.toBeInTheDocument();
    expect(screen.getByText(/archived, so its model can’t change/u)).toBeInTheDocument();
  });

  it("names the workspace default for a bot that follows it, with its price", async () => {
    fetchMock.mockResolvedValueOnce(stored(null, 0, "anthropic/claude-opus-5.5"));
    section();
    expect(
      await screen.findByText("Workspace default · anthropic/claude-opus-5.5"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Anthropic: Claude Opus 5\.5 · \$5 in \/ \$25 out per M/u),
    ).toBeInTheDocument();
    expect(screen.queryByText("Wallie’s default")).not.toBeInTheDocument();
  });

  it("offers the workspace default as the picker's first option, and keeps it after a save", async () => {
    fetchMock
      .mockResolvedValueOnce(stored("openai/gpt-6.2-sol", 3, "anthropic/claude-opus-5.5"))
      .mockResolvedValueOnce(saved(null, 4));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Change model" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Workspace default · anthropic\/claude-opus-5\.5/u }),
    );
    expect(screen.getByText(/owners and admins chose for bots without their own/u));
    fireEvent.click(screen.getByRole("button", { name: "Save model" }));
    expect(
      await screen.findByText("Workspace default · anthropic/claude-opus-5.5"),
    ).toBeInTheDocument();
    expect(JSON.parse(fetchMock.mock.calls[1]![1]!.body as string)).toEqual({
      model: null,
      expectedRevision: 3,
    });
  });

  it("shows the bot's own model over the workspace default", async () => {
    fetchMock.mockResolvedValueOnce(stored("openai/gpt-6.2-sol", 1, "anthropic/claude-opus-5.5"));
    section();
    expect(await screen.findByText("openai/gpt-6.2-sol")).toBeInTheDocument();
    expect(screen.queryByText(/Workspace default/u)).not.toBeInTheDocument();
  });

  it("warns when OpenRouter dropped the workspace default a bot follows", async () => {
    fetchMock.mockResolvedValueOnce(stored(null, 0, "acme/retired"));
    section();
    expect(
      await screen.findByText(/OpenRouter no longer lists acme\/retired/u),
    ).toBeInTheDocument();
  });

  it("offers to load again after a failed read", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ code: "server" }, { status: 500 }))
      .mockResolvedValueOnce(stored(null, 0));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Wallie’s default")).toBeInTheDocument();
  });
});

describe("bot model contracts", () => {
  it("maps a bot model to and from its catalog id", () => {
    expect(botModelCatalogId("openai/gpt-6.2-sol")).toBe("openrouter/openai/gpt-6.2-sol");
    expect(botModelOfCatalogId("openrouter/openai/gpt-6.2-sol")).toBe("openai/gpt-6.2-sol");
    expect(botModelOfCatalogId("openai/gpt-6.2-sol")).toBeNull();
    expect(botModelOfCatalogId("openrouter/gpt-6.2-sol")).toBeNull();
  });

  it("reads failures by code, then by status", () => {
    expect(botModelErrorFromResponse(422, { code: "invalid_model" })).toBe("invalid_model");
    expect(botModelErrorFromResponse(429, null)).toBe("rate_limited");
    expect(botModelErrorFromResponse(401, {})).toBe("unauthenticated");
    expect(botModelErrorFromResponse(404, { code: "unknown" })).toBe("not_found");
    expect(botModelErrorFromResponse(502, null)).toBe("server");
  });

  it("warns about a saved model only when the catalog can tell", () => {
    const ready = { status: "ready", models: catalog } as const;
    expect(botModelWarning(ready, null)).toBeNull();
    expect(botModelWarning(ready, "openai/gpt-6.2-sol")).toBeNull();
    expect(botModelWarning(ready, "acme/chat-only")).toMatch(/no longer supports tool calling/u);
    expect(botModelWarning(ready, "acme/unknown")).toMatch(/no longer lists/u);
    expect(botModelWarning({ status: "loading" }, "acme/unknown")).toBeNull();
    // An empty catalog (before its first refresh) says nothing about any model.
    expect(botModelWarning({ status: "ready", models: [] }, "acme/unknown")).toBeNull();
  });
});
