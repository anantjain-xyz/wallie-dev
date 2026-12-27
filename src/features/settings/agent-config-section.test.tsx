// @vitest-environment jsdom

import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { AgentConfigSection } from "@/features/settings/agent-config-section";

const initialAgentConfig = {
  agent_effort: "xhigh",
  agent_model: "gpt-5.5",
  agent_provider: "codex",
  concurrency_limit: 1,
  max_retries: 3,
  stall_timeout_ms: 900_000,
};

setUpOverlayDom();

function renderSection(
  setFlashMessage = vi.fn(),
  withOverlays = false,
  agentConfig: Record<string, unknown> = initialAgentConfig,
  initialCursorConnected?: boolean,
) {
  const section = (
    <AgentConfigSection
      canManage
      initialAgentConfig={agentConfig as typeof initialAgentConfig}
      initialCursorConnected={initialCursorConnected}
      setFlashMessage={setFlashMessage}
      workspaceId="00000000-0000-4000-8000-000000000001"
      workspaceSlug="northwind"
    />
  );
  render(withOverlays ? <OverlayProvider>{section}</OverlayProvider> : section);
  return setFlashMessage;
}

describe("AgentConfigSection saves", () => {
  it("saves a selected agent effort", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ entries: [{ key: "agent_effort", value: "max" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderSection(vi.fn(), true);

    await user.click(screen.getByRole("combobox", { name: "Effort" }));
    await user.click(screen.getByRole("option", { name: "Max" }));
    await user.click(screen.getByRole("button", { name: "Save runtime settings" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, request] = fetchMock.mock.calls[0] ?? [];
    expect(JSON.parse(String(request?.body))).toEqual({
      config: { agent_effort: "max" },
      workspaceId: "00000000-0000-4000-8000-000000000001",
    });
  });

  it("renders field-level errors from the atomic response", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          error: "Agent configuration contains invalid fields.",
          fieldErrors: { agent_model: "The selected model is unavailable." },
        },
        { status: 400 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const setFlashMessage = renderSection();

    const modelInput = screen.getByDisplayValue("gpt-5.5");
    await user.clear(modelInput);
    await user.type(modelInput, "gpt-5.6");
    await user.click(screen.getByRole("button", { name: "Save runtime settings" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The selected model is unavailable.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "error",
      text: "Couldn’t save runtime settings. Check your settings, then try again.",
    });
  });

  it("blocks the entire batch when a dirty field is cleared", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderSection();

    await user.clear(screen.getByDisplayValue("gpt-5.5"));
    const retriesInput = screen.getByDisplayValue("3");
    await user.clear(retriesInput);
    await user.type(retriesInput, "4");

    expect(screen.getByRole("alert")).toHaveTextContent("Model is required.");
    expect(screen.getByRole("button", { name: "Save runtime settings" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("AgentConfigSection provider options and copy", () => {
  it("renders Provider, Model, and Effort with the contracted help copy", () => {
    renderSection();

    expect(screen.getByRole("combobox", { name: "Provider" })).toBeInTheDocument();
    expect(screen.getByText("Choose the coding agent Wallie uses for runs.")).toBeInTheDocument();
    expect(
      screen.getByText("Model identifier passed to the selected provider."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Reasoning effort passed to the selected provider."),
    ).toBeInTheDocument();
  });

  it("offers all supported providers in the Provider select", async () => {
    const user = userEvent.setup();
    renderSection(vi.fn(), true);

    await user.click(screen.getByRole("combobox", { name: "Provider" }));
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "OpenCode",
      "Codex",
      "Claude Code",
      "Cursor",
      "Pi",
    ]);
    expect(screen.queryByRole("option", { name: "Not configured" })).not.toBeInTheDocument();
  });

  it("hides unsupported effort configuration for Cursor", () => {
    renderSection(vi.fn(), false, {
      ...initialAgentConfig,
      agent_model: "auto",
      agent_provider: "cursor",
    });

    expect(screen.queryByRole("combobox", { name: "Effort" })).not.toBeInTheDocument();
    expect(screen.queryByText("Reasoning effort passed to the selected provider.")).toBeNull();
  });

  it("accepts catalog Auto and saves the auto-smart id", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("/api/cursor/models")
        ? Response.json({
            models: [
              { label: "Auto", value: "auto-smart" },
              { label: "Composer 2", value: "composer-2" },
            ],
          })
        : Response.json({ entries: [{ key: "agent_model", value: "auto-smart" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderSection(
      vi.fn(),
      true,
      {
        ...initialAgentConfig,
        agent_model: "auto",
        agent_provider: "cursor",
      },
      true,
    );

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Model" })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("combobox", { name: "Model" }));
    await user.click(screen.getByRole("option", { name: "Auto" }));

    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("Auto");
    expect(screen.queryByText(/must start with/i)).not.toBeInTheDocument();
    expect(
      screen.getByText("Model identifier passed to the selected provider."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save runtime settings" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Save runtime settings" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, request]) => request?.method === "POST")).toBe(true),
    );
    const saveCall = fetchMock.mock.calls.find(([, request]) => request?.method === "POST");
    expect(JSON.parse(String(saveCall?.[1]?.body))).toEqual({
      config: { agent_model: "auto-smart" },
      workspaceId: "00000000-0000-4000-8000-000000000001",
    });
  });
});

describe("AgentConfigSection missing provider fallback", () => {
  it("displays Codex for a missing provider without writing or marking dirty", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderSection(vi.fn(), false, { ...initialAgentConfig, agent_provider: undefined });

    expect(screen.getByRole("combobox", { name: "Provider" })).toHaveTextContent("Codex");
    expect(screen.queryByRole("button", { name: "Discard changes" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save runtime settings" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
