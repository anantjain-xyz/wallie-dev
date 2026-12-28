// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  SandboxProviderSection,
  type SandboxConnectionChecksRenderer,
} from "@/features/settings/sandbox-provider-section";
import {
  VERCEL_TOKEN_LOOKUP_DEBOUNCE_MS,
  VERCEL_TOKEN_LOOKUP_MIN_LENGTH,
} from "@/features/settings/vercel-target-picker";
import type {
  SandboxConnectionPreviews,
  SandboxSettingsResponse,
} from "@/lib/sandbox-connections/contracts";
import type { SandboxProvider } from "@/lib/sandbox";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const timestamp = "2026-07-17T12:00:00.000Z";
const axeOptions = { rules: { "color-contrast": { enabled: false } } };

const vercelConnection = {
  connectionRevision: "revision-vercel",
  lastValidationError: null,
  projectId: "prj_123",
  projectName: "wallie-sandboxes",
  status: "connected" as const,
  teamId: "team_123",
  tokenPreview: "vca_…1234",
  updatedAt: timestamp,
  workspaceId,
};

const e2bConnection = {
  apiKeyPreview: "e2b_…1234",
  connectionRevision: "revision-e2b",
  lastValidationError: null,
  status: "connected" as const,
  template: null,
  updatedAt: timestamp,
  workspaceId,
};

const daytonaConnection = {
  apiKeyPreview: "daytona_…1234",
  apiUrl: "https://app.daytona.io/api",
  connectionRevision: "revision-daytona",
  lastValidationError: null,
  status: "connected" as const,
  target: "us",
  updatedAt: timestamp,
  workspaceId,
};

function sandboxSettings(
  connections: Partial<SandboxConnectionPreviews> = {},
): SandboxSettingsResponse {
  return {
    activeProvider: "vercel",
    connections: { daytona: null, e2b: null, vercel: null, ...connections },
    enabledProviders: ["vercel", "e2b", "daytona"],
    revision: 1,
    updatedAt: null,
  };
}

const updatedLabel = "Updated Jul 17, 2026";
const syntheticToken = "synthetic-vercel-token-0001";

/** Pastes a token into the Vercel form, which loads on demand. */
async function pasteToken(user: ReturnType<typeof userEvent.setup>, token = syntheticToken) {
  const input = await screen.findByLabelText("Vercel token");
  await user.click(input);
  await user.paste(token);
  return input;
}

function renderSection({
  canManage = true,
  connectionChecks,
  settings = sandboxSettings(),
  stateful = false,
  variant,
}: {
  canManage?: boolean;
  connectionChecks?: SandboxConnectionChecksRenderer;
  settings?: SandboxSettingsResponse;
  stateful?: boolean;
  variant?: "onboarding" | "settings";
} = {}) {
  const onSettingsChange = vi.fn();
  const onDraftStateChange = vi.fn();
  const setFlashMessage = vi.fn();

  function Harness() {
    const [currentSettings, setCurrentSettings] = useState(settings);
    return (
      <SandboxProviderSection
        canManage={canManage}
        connectionChecks={connectionChecks}
        onDraftStateChange={onDraftStateChange}
        onSettingsChange={(next) => {
          onSettingsChange(next);
          if (stateful) setCurrentSettings(next);
        }}
        setFlashMessage={setFlashMessage}
        settings={currentSettings}
        variant={variant}
        workspaceId={workspaceId}
      />
    );
  }

  render(
    <OverlayProvider>
      <Harness />
    </OverlayProvider>,
  );
  // From `sm` up the Settings section always shows its form; jsdom has no media queries, so
  // open it (the onboarding variant has no disclosure).
  const disclosure = document.querySelector<HTMLDetailsElement>(
    "details[data-settings-disclosure]",
  );
  if (disclosure) disclosure.open = true;

  return { onDraftStateChange, onSettingsChange, setFlashMessage };
}

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: query.includes("reduce"),
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.removeAttribute("data-scroll-locked");
  document.body.removeAttribute("style");
});

describe("SandboxProviderSection provider selection", () => {
  it("reveals only the selected provider form during onboarding", async () => {
    const user = userEvent.setup();
    renderSection({ settings: sandboxSettings(), variant: "onboarding" });

    expect(screen.getByText("Choose a provider to configure")).toBeVisible();
    // Nothing is connected, so no card claims to be the workspace default.
    expect(screen.queryByText("Workspace default")).not.toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Vercel Sandbox/ }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Connect Vercel Sandbox",
    ]);
    expect(await screen.findByLabelText("Vercel token")).toBeVisible();
    expect(screen.getByRole("link", { name: /Create a token in Vercel/ })).toHaveAttribute(
      "href",
      "https://vercel.com/account/settings/tokens",
    );
    expect(screen.getByLabelText("Vercel token")).toHaveAccessibleDescription(
      /scope set to the team that owns your sandbox project/,
    );
    expect(screen.getByRole("button", { name: "Enter IDs instead" })).toBeVisible();
    const connect = screen.getByRole("button", { name: "Connect Vercel Sandbox" });
    expect(connect).toBeDisabled();
    expect(connect).toHaveAccessibleDescription("Paste a Vercel token to continue.");
    expect(screen.queryByLabelText("Team ID")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Project ID")).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    expect(screen.getByRole("heading", { name: "Connect E2B" })).toBeVisible();
    expect(screen.getByLabelText("API key")).toBeVisible();
    expect(screen.getByRole("link", { name: /Get an API key/ })).toHaveAttribute(
      "href",
      "https://e2b.dev/dashboard?tab=keys",
    );
    expect(
      screen.queryByRole("heading", { name: "Connect Vercel Sandbox" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Daytona/ }));
    expect(screen.getByRole("heading", { name: "Connect Daytona" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Get an API key/ })).toHaveAttribute(
      "href",
      "https://app.daytona.io/dashboard/keys",
    );
    expect(screen.getByLabelText("API URL (optional)")).toBeVisible();
    expect(screen.getByLabelText("Target (optional)")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Connect E2B" })).not.toBeInTheDocument();
  });

  it("badges only the connected default and other connected providers", () => {
    renderSection({
      settings: sandboxSettings({
        daytona: { ...daytonaConnection, status: "error" },
        e2b: e2bConnection,
        vercel: vercelConnection,
      }),
    });

    const card = (name: RegExp) => screen.getByRole("radio", { name }).closest("label")!;
    expect(within(card(/Vercel Sandbox/)).getByText("Workspace default")).toBeVisible();
    expect(within(card(/E2B/)).getByText("Connected")).toBeVisible();
    expect(within(card(/E2B/)).queryByText("Workspace default")).not.toBeInTheDocument();
    expect(within(card(/Daytona/)).getByText("Needs attention")).toBeVisible();
  });

  it("selects a connected provider that isn't the default yet during onboarding", () => {
    renderSection({ settings: sandboxSettings({ e2b: e2bConnection }), variant: "onboarding" });

    expect(screen.getByRole("radio", { name: /E2B/ })).toBeChecked();
    expect(screen.queryByText("Workspace default")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set as workspace default" })).toBeVisible();
  });

  it("summarizes Settings without claiming an unconnected default", () => {
    renderSection({ settings: sandboxSettings() });
    expect(screen.getByText("No sandbox connected")).toBeInTheDocument();
    expect(screen.queryByText("Vercel Sandbox · Not connected")).not.toBeInTheDocument();
    cleanup();

    renderSection({ settings: sandboxSettings({ e2b: e2bConnection }) });
    expect(screen.getByText("E2B · Not the workspace default")).toBeInTheDocument();
  });

  it("applies the settings returned when a first connection becomes the default", async () => {
    const user = userEvent.setup();
    const adopted: SandboxSettingsResponse = {
      ...sandboxSettings({ e2b: e2bConnection }),
      activeProvider: "e2b",
      revision: 2,
      updatedAt: timestamp,
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ connection: e2bConnection, settings: adopted }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    const { onSettingsChange, setFlashMessage } = renderSection({
      stateful: true,
      variant: "onboarding",
    });

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    await user.type(screen.getByLabelText("API key"), "e2b_secret");
    await user.click(screen.getByRole("button", { name: "Save connection" }));

    await waitFor(() => expect(onSettingsChange).toHaveBeenCalledWith(adopted));
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "success",
      text: "E2B connected and set as the workspace default.",
    });
    expect(screen.getByText("Workspace default")).toBeVisible();
  });

  it.each([
    ["API URL (optional)", "https://daytona.example.test/api"],
    ["Target (optional)", "draft-target"],
  ])(
    "keeps the Daytona %s draft guarded after selecting another provider",
    async (label, value) => {
      const user = userEvent.setup();
      const { onDraftStateChange } = renderSection({
        settings: sandboxSettings({ daytona: daytonaConnection }),
        variant: "onboarding",
      });
      const daytona = screen.getByRole("radio", { name: /Daytona/ });
      const e2b = screen.getByRole("radio", { name: /E2B/ });
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: false, pending: false });

      await user.click(daytona);
      await user.click(screen.getByRole("button", { name: "Replace connection" }));
      await user.clear(screen.getByLabelText(label));
      await user.type(screen.getByLabelText(label), value);
      await user.type(screen.getByLabelText("API key"), "synthetic-daytona-key");
      await user.click(e2b);
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, pending: false });

      await user.click(daytona);
      await user.click(screen.getByRole("button", { name: "Replace connection" }));
      expect(screen.getByLabelText(label)).toHaveValue(value);
      expect(screen.getByLabelText("API key")).toHaveValue("");
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: false, pending: false });
    },
  );
});

describe("SandboxProviderSection saves", () => {
  const cases: Array<{
    body: Record<string, string>;
    connection: SandboxConnectionPreviews[SandboxProvider];
    fields: Array<[label: string, value: string]>;
    label: string;
    provider: SandboxProvider;
  }> = [
    {
      body: { projectId: "prj_new", teamId: "team_new", token: "vca_new" },
      connection: vercelConnection,
      fields: [
        ["Vercel token", "vca_new"],
        ["Team ID", "team_new"],
        ["Project ID", "prj_new"],
      ],
      label: "Vercel Sandbox",
      provider: "vercel",
    },
    {
      body: { apiKey: "e2b_new" },
      connection: e2bConnection,
      fields: [["API key", "e2b_new"]],
      label: "E2B",
      provider: "e2b",
    },
    {
      body: { apiKey: "e2b_new", template: "wallie-8gb" },
      connection: { ...e2bConnection, template: "wallie-8gb" },
      fields: [
        ["API key", "e2b_new"],
        ["Template (optional)", "wallie-8gb"],
      ],
      label: "E2B",
      provider: "e2b",
    },
    {
      body: {
        apiKey: "daytona_new",
        apiUrl: "https://app.daytona.io/api",
        target: "us",
      },
      connection: daytonaConnection,
      fields: [
        ["API key", "daytona_new"],
        ["API URL (optional)", "https://app.daytona.io/api"],
        ["Target (optional)", "us"],
      ],
      label: "Daytona",
      provider: "daytona",
    },
  ];

  it.each(cases)("saves $label through its provider-specific route", async (testCase) => {
    const user = userEvent.setup();
    const settings = sandboxSettings();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ connection: testCase.connection }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    const { onSettingsChange, setFlashMessage } = renderSection({ settings });

    await user.click(screen.getByRole("radio", { name: new RegExp(testCase.label) }));
    if (testCase.provider === "vercel") {
      await user.click(await screen.findByRole("button", { name: "Enter IDs instead" }));
    }
    for (const [label, value] of testCase.fields) {
      await user.clear(screen.getByLabelText(label));
      await user.type(screen.getByLabelText(label), value);
    }
    await user.click(
      screen.getByRole("button", {
        name: testCase.provider === "vercel" ? "Connect Vercel Sandbox" : "Save connection",
      }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/sandbox-connections/${testCase.provider}`,
      expect.objectContaining({
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      }),
    );
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual(testCase.body);
    expect(onSettingsChange).toHaveBeenCalledWith({
      ...settings,
      connections: { ...settings.connections, [testCase.provider]: testCase.connection },
    });
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "success",
      text: `${testCase.label} connection saved.`,
    });
  });

  it("locks the E2B fields during a save", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {}));
    renderSection({ variant: "onboarding" });
    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    const key = screen.getByLabelText("API key");
    await user.type(key, "synthetic-e2b-key");
    await user.click(screen.getByRole("button", { name: "Save connection" }));
    expect(key).toBeDisabled();
    expect(screen.getByLabelText("Template (optional)")).toBeDisabled();
  });

  it("locks Daytona fields during a save and preserves the draft after failure", async () => {
    const user = userEvent.setup();
    let resolveSave!: (response: Response) => void;
    const deferredSave = new Promise<Response>((resolve) => {
      resolveSave = resolve;
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockReturnValue(deferredSave);
    const { onDraftStateChange, onSettingsChange, setFlashMessage } = renderSection({
      variant: "onboarding",
    });

    await user.click(screen.getByRole("radio", { name: /Daytona/ }));
    const fields = [
      [screen.getByLabelText("API key"), "synthetic-daytona-key"],
      [screen.getByLabelText("API URL (optional)"), "https://daytona.example.test/api"],
      [screen.getByLabelText("Target (optional)"), "draft-target"],
    ] as const;
    for (const [input, value] of fields) await user.type(input, value);

    const save = screen.getByRole("button", { name: "Save connection" });
    await user.click(save);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(save).toBeDisabled();
    for (const [input] of fields) expect(input).toBeDisabled();
    expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, pending: true });

    resolveSave(Response.json({ error: "Validation failed." }, { status: 422 }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "error",
      text: "Couldn’t save the Daytona connection. Check the connection details and try again.",
    });
    expect(onSettingsChange).not.toHaveBeenCalled();
    // The draft state is reported from an effect, which can run after the button re-enables.
    await waitFor(() =>
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, pending: false }),
    );
    for (const [input, value] of fields) {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(value);
    }
  });

  it.each(["E2B", "Daytona"])("offers a retry when the save couldn't reach %s", async (label) => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: `${label} connection check could not finish.` }, { status: 400 }),
    );
    const { setFlashMessage } = renderSection({ variant: "onboarding" });

    await user.click(screen.getByRole("radio", { name: new RegExp(label) }));
    await user.type(screen.getByLabelText("API key"), "synthetic-key");
    await user.click(screen.getByRole("button", { name: "Save connection" }));

    await waitFor(() =>
      expect(setFlashMessage).toHaveBeenCalledWith({
        kind: "error",
        text: `Wallie couldn’t reach ${label} to check the connection. Try again.`,
      }),
    );
  });
});

describe("Vercel target discovery", () => {
  const northwind = { id: "team_123", name: "Northwind", slug: "northwind" };
  const acme = { id: "team_other", name: "acme", slug: "acme" };
  const lookupUrl = `/api/workspaces/${workspaceId}/sandbox-connections/vercel/targets`;

  it("restores a saved target by name and scopes projects to the chosen team", async () => {
    const user = userEvent.setup();
    const saveRequest = Promise.withResolvers<Response>();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind, acme] }))
      .mockResolvedValueOnce(
        Response.json({
          projects: [
            { id: "prj_other", name: "Other runner" },
            { id: "prj_123", name: "Wallie runner" },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_acme", name: "Acme runner" }] }))
      .mockReturnValueOnce(saveRequest.promise);
    const { onSettingsChange } = renderSection({
      settings: sandboxSettings({ vercel: vercelConnection }),
      stateful: true,
    });

    await user.click(screen.getByRole("button", { name: "Replace connection" }));
    await pasteToken(user);

    const team = await screen.findByRole("combobox", { name: "Team" });
    const form = team.closest("form")!;
    expect(team).toHaveTextContent("Northwind · northwind");
    expect(new FormData(form).get("vercel-team")).toBe("team_123");
    expect(await screen.findByRole("combobox", { name: "Project" })).toHaveTextContent(
      "Wallie runner · northwind",
    );
    expect(new FormData(form).get("vercel-project")).toBe("prj_123");

    await user.click(screen.getByText("Team", { selector: "label" }));
    const listbox = screen.getByRole("listbox");
    expect(within(listbox).getByRole("option", { name: "Northwind · northwind" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(listbox).getByRole("option", { name: "acme" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(team).toHaveFocus();

    await user.keyboard("{Enter}{Enter}");
    expect(requests).toHaveBeenCalledTimes(2);
    await user.keyboard("{Enter}{ArrowDown}{Enter}");
    expect(team).toHaveFocus();
    expect(team).toHaveTextContent("acme");
    expect(new FormData(form).get("vercel-team")).toBe("team_other");
    const project = await screen.findByRole("combobox", { name: "Project" });
    expect(project).toHaveTextContent("Acme runner · acme");
    expect(new FormData(form).get("vercel-project")).toBe("prj_acme");
    await user.click(screen.getByText("Project", { selector: "label" }));
    const projectOptions = screen.getByRole("listbox", { name: "Project" });
    expect(
      within(projectOptions).getByRole("option", { name: "Acme runner · acme" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(projectOptions).queryByRole("option", { name: "Wallie runner · northwind" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{ArrowUp}{Escape}");
    expect(projectOptions).not.toBeInTheDocument();
    expect(project).toHaveFocus();
    expect(new FormData(form).get("vercel-project")).toBe("prj_acme");

    const save = screen.getByRole("button", { name: "Connect Vercel Sandbox" });
    await user.keyboard("{Enter}{Home}{Enter}");
    expect(project).toHaveTextContent("Choose a project");
    expect(new FormData(form).get("vercel-project")).toBe("");
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription("Choose a project to continue.");
    await user.keyboard("{Enter}{ArrowDown}{Enter}");
    expect(project).toHaveFocus();
    expect(project).toHaveTextContent("Acme runner · acme");
    expect(new FormData(form).get("vercel-project")).toBe("prj_acme");
    expect(
      requests.mock.calls.map(([url, init]) => [
        url,
        init?.method,
        JSON.parse(init!.body as string),
      ]),
    ).toEqual([
      [lookupUrl, "POST", { token: syntheticToken }],
      [lookupUrl, "POST", { token: syntheticToken, teamId: "team_123" }],
      [lookupUrl, "POST", { token: syntheticToken, teamId: "team_other" }],
    ]);
    expect(onSettingsChange).not.toHaveBeenCalled();

    await user.click(save);
    expect(JSON.parse(requests.mock.calls[3]![1]!.body as string)).toEqual({
      projectId: "prj_acme",
      teamId: "team_other",
      token: syntheticToken,
    });
    expect(team).toBeDisabled();
    expect(new FormData(form).has("vercel-team")).toBe(false);
    expect(project).toBeDisabled();
    expect(new FormData(form).has("vercel-project")).toBe(false);
    await user.click(team);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await act(async () =>
      saveRequest.resolve(
        Response.json({
          connection: { ...vercelConnection, teamId: "team_other", projectId: "prj_acme" },
        }),
      ),
    );
    expect(onSettingsChange).toHaveBeenCalledOnce();
  });

  it("aborts stale project lookups when onboarding changes or clears the team", async () => {
    const user = userEvent.setup();
    const stale = Promise.withResolvers<Response>();
    const cleared = Promise.withResolvers<Response>();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind, acme] }))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_acme", name: "Acme runner" }] }))
      .mockReturnValueOnce(cleared.promise);
    const { onSettingsChange } = renderSection({ variant: "onboarding" });

    await user.click(screen.getByRole("radio", { name: /Vercel Sandbox/ }));
    await pasteToken(user);
    const team = await screen.findByRole("combobox", { name: "Team" });
    const save = screen.getByRole("button", { name: "Connect Vercel Sandbox" });
    expect(team).toHaveTextContent("Choose a team");
    expect(requests).toHaveBeenCalledOnce();

    await user.click(team);
    await user.click(screen.getByRole("option", { name: "Northwind · northwind" }));
    const staleSignal = requests.mock.calls[1]?.[1]?.signal;
    expect(staleSignal?.aborted).toBe(false);
    expect(team).toBeEnabled();
    await user.click(team);
    await user.click(screen.getByRole("option", { name: "acme" }));
    expect(staleSignal?.aborted).toBe(true);
    expect(await screen.findByRole("combobox", { name: "Project" })).toHaveTextContent(
      "Acme runner · acme",
    );
    expect(new FormData(team.closest("form")!).get("vercel-project")).toBe("prj_acme");

    const staleProjects = { projects: [{ id: "prj_stale", name: "Stale runner" }] };
    await act(async () => stale.resolve(Response.json(staleProjects)));
    expect(screen.getByRole("combobox", { name: "Project" })).toHaveTextContent(
      "Acme runner · acme",
    );
    expect(new FormData(team.closest("form")!).get("vercel-project")).toBe("prj_acme");

    await user.click(team);
    await user.click(screen.getByRole("option", { name: "Northwind · northwind" }));
    expect(screen.queryByRole("combobox", { name: "Project" })).not.toBeInTheDocument();
    expect(save).toBeDisabled();
    const clearedSignal = requests.mock.calls[3]?.[1]?.signal;
    expect(clearedSignal?.aborted).toBe(false);
    await user.click(team);
    await user.click(screen.getByRole("option", { name: "Choose a team" }));
    expect(clearedSignal?.aborted).toBe(true);
    await act(async () => cleared.resolve(Response.json(staleProjects)));
    expect(new FormData(team.closest("form")!).get("vercel-team")).toBe("");
    expect(team).toHaveTextContent("Choose a team");
    expect(screen.queryByRole("combobox", { name: "Project" })).not.toBeInTheDocument();
    expect(screen.queryByText("Loading projects…")).not.toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(requests).toHaveBeenCalledTimes(4);
    expect(onSettingsChange).not.toHaveBeenCalled();
  });

  it("hides Team for an empty result and automatically selects a lone team", async () => {
    const user = userEvent.setup();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [] }))
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(
        Response.json({ projects: [{ id: "prj_123", name: "Wallie runner" }] }),
      );
    renderSection();

    const input = await pasteToken(user);
    expect(await screen.findByText(/No teams found/)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Team" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Vercel Sandbox" })).toBeDisabled();
    expect(requests).toHaveBeenCalledOnce();

    // A corrected paste looks the teams up again.
    await user.clear(input);
    await user.paste(syntheticToken);
    expect(await screen.findByRole("combobox", { name: "Team" })).toHaveTextContent(
      "Northwind · northwind",
    );
    const project = await screen.findByRole("combobox", { name: "Project" });
    expect(project).toHaveTextContent("Wallie runner · northwind");
    expect(new FormData(project.closest("form")!).get("vercel-project")).toBe("prj_123");
    expect(screen.getByRole("button", { name: "Connect Vercel Sandbox" })).toBeEnabled();
    expect(requests).toHaveBeenCalledTimes(3);
    expect(requests).toHaveBeenLastCalledWith(
      lookupUrl,
      expect.objectContaining({
        body: JSON.stringify({ token: syntheticToken, teamId: "team_123" }),
      }),
    );
  });

  it("requires reselection when the saved project is missing and preserves the manual target", async () => {
    const user = userEvent.setup();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(
        Response.json({ projects: [{ id: "prj_replacement", name: "New runner" }] }),
      );
    const { onSettingsChange } = renderSection({
      settings: sandboxSettings({ vercel: { ...vercelConnection, projectName: null } }),
      variant: "onboarding",
    });
    expect(screen.getByText("Connected project · name unavailable")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Go to sandbox check" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Replace connection" }));
    await pasteToken(user);
    expect(await screen.findByText(/Saved project unavailable/)).toBeVisible();
    const project = screen.getByRole("combobox", { name: "Project" });
    const save = screen.getByRole("button", { name: "Connect Vercel Sandbox" });
    expect(project).toHaveTextContent("Choose a project");
    expect(new FormData(project.closest("form")!).get("vercel-project")).toBe("");
    expect(save).toBeDisabled();

    await user.click(project);
    await user.click(screen.getByRole("option", { name: "New runner · northwind" }));
    expect(project).toHaveFocus();
    expect(screen.queryByText(/Saved project unavailable/)).not.toBeInTheDocument();
    expect(save).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Enter IDs instead" }));
    expect(screen.queryByRole("combobox", { name: "Project" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Team ID from Team Settings/ })).toHaveAttribute(
      "href",
      expect.stringContaining("find-your-team-id"),
    );
    expect(screen.getByLabelText("Team ID")).toHaveValue("team_123");
    expect(screen.getByLabelText("Project ID")).toHaveValue("prj_123");
    expect(requests).toHaveBeenCalledTimes(2);
    expect(onSettingsChange).not.toHaveBeenCalled();
  });
});

describe("Vercel connect form", () => {
  const northwind = { id: "team_123", name: "Northwind", slug: "northwind" };
  const lookupUrl = `/api/workspaces/${workspaceId}/sandbox-connections/vercel/targets`;

  async function openVercelForm(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("radio", { name: /Vercel Sandbox/ }));
    return screen.findByLabelText("Vercel token");
  }

  it("waits for a full token, debounces typing, and aborts a superseded lookup", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<Response>();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_123", name: "Runner" }] }));
    renderSection({ variant: "onboarding" });
    const input = await openVercelForm(user);
    const connect = screen.getByRole("button", { name: "Connect Vercel Sandbox" });

    await user.type(input, "short");
    await new Promise((resolve) => setTimeout(resolve, VERCEL_TOKEN_LOOKUP_DEBOUNCE_MS + 100));
    expect(requests).not.toHaveBeenCalled();
    expect(connect).toHaveAccessibleDescription("Paste the full token to load your teams.");

    // Typing on past the minimum length still sends a single lookup for the finished token.
    const typed = "short-but-now-long-enough";
    expect(typed.length).toBeGreaterThanOrEqual(VERCEL_TOKEN_LOOKUP_MIN_LENGTH);
    await user.type(input, typed.slice("short".length));
    await waitFor(() => expect(requests).toHaveBeenCalledOnce());
    expect(JSON.parse(requests.mock.calls[0]![1]!.body as string)).toEqual({ token: typed });
    expect(await screen.findByText("Loading teams…", { selector: "[role=status]" })).toBeVisible();
    const firstSignal = requests.mock.calls[0]![1]!.signal!;

    await user.clear(input);
    await user.paste(syntheticToken);
    expect(firstSignal.aborted).toBe(true);
    await act(async () => first.resolve(Response.json({ teams: [{ ...northwind, id: "stale" }] })));
    const project = await screen.findByRole("combobox", { name: "Project" });
    expect(project).toHaveTextContent("Runner · northwind");
    expect(new FormData(project.closest("form")!).get("vercel-team")).toBe("team_123");
    expect(requests.mock.calls.map(([url]) => url)).toEqual([lookupUrl, lookupUrl, lookupUrl]);
    expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual({
      token: syntheticToken,
    });
    expect(connect).toBeEnabled();
    expect(connect).not.toHaveAccessibleDescription();
  });

  it("looks up teams for a token shorter than Vercel's legacy 24 characters", async () => {
    const user = userEvent.setup();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_123", name: "Runner" }] }));
    renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    const shortToken = "vcp_12345678";
    expect(shortToken.length).toBeLessThan(20);
    expect(shortToken.length).toBeGreaterThanOrEqual(VERCEL_TOKEN_LOOKUP_MIN_LENGTH);

    await pasteToken(user, shortToken);

    expect(await screen.findByRole("combobox", { name: "Project" })).toHaveTextContent(
      "Runner · northwind",
    );
    expect(JSON.parse(requests.mock.calls[0]![1]!.body as string)).toEqual({ token: shortToken });
  });

  it("opens the manual ID fields when the token can't list teams", async () => {
    const user = userEvent.setup();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json(
          { error: "This token couldn’t list those Vercel targets. Check its access." },
          { status: 422 },
        ),
      );
    renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    await pasteToken(user);

    expect(await screen.findByText(/can’t list its teams and projects/)).toBeVisible();
    expect(screen.getByLabelText("Team ID")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Choose from your teams instead" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const connect = screen.getByRole("button", { name: "Connect Vercel Sandbox" });
    expect(connect).toHaveAccessibleDescription("Enter the team ID to continue.");
    await user.type(screen.getByLabelText("Team ID"), "team_123");
    expect(connect).toHaveAccessibleDescription("Enter the project ID to continue.");
    await user.type(screen.getByLabelText("Project ID"), "prj_123");
    expect(connect).toBeEnabled();
    expect(requests).toHaveBeenCalledOnce();
  });

  it("keeps the chosen team when a project lookup is refused", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ error: "Restricted." }, { status: 422 }));
    renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    await pasteToken(user);

    expect(await screen.findByLabelText("Team ID")).toHaveValue("team_123");
    expect(screen.getByLabelText("Project ID")).toHaveValue("");
    expect(screen.queryByRole("combobox", { name: "Team" })).not.toBeInTheDocument();
  });

  it("moves a refused save to the manual fields and marks the field Vercel rejected", async () => {
    const user = userEvent.setup();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_123", name: "Runner" }] }))
      .mockResolvedValueOnce(
        Response.json({ error: "Vercel project not found for that team." }, { status: 422 }),
      );
    const { onSettingsChange, setFlashMessage } = renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    await pasteToken(user);
    await screen.findByRole("combobox", { name: "Project" });

    await user.click(screen.getByRole("button", { name: "Connect Vercel Sandbox" }));

    const projectId = await screen.findByLabelText("Project ID");
    expect(projectId).toHaveValue("prj_123");
    expect(screen.getByLabelText("Team ID")).toHaveValue("team_123");
    expect(projectId).toHaveAttribute("aria-invalid", "true");
    expect(projectId).toHaveAccessibleDescription(
      "Vercel couldn’t find the project for that team. Check the IDs.",
    );
    expect(setFlashMessage).not.toHaveBeenCalled();
    expect(onSettingsChange).not.toHaveBeenCalled();
    expect(requests).toHaveBeenCalledTimes(3);

    await user.type(projectId, "4");
    expect(projectId).not.toHaveAttribute("aria-invalid");
  });

  it("offers a retry and keeps the team and project pickers when the save couldn't reach Vercel", async () => {
    const user = userEvent.setup();
    const saveUrl = `/api/workspaces/${workspaceId}/sandbox-connections/vercel`;
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_123", name: "Runner" }] }))
      .mockResolvedValueOnce(
        Response.json({ error: "Vercel connection check could not finish." }, { status: 400 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "Vercel connection check could not finish." }, { status: 400 }),
      );
    const { onSettingsChange, setFlashMessage } = renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    await pasteToken(user);
    const team = await screen.findByRole("combobox", { name: "Team" });
    const project = await screen.findByRole("combobox", { name: "Project" });
    const connect = screen.getByRole("button", { name: "Connect Vercel Sandbox" });

    await user.click(connect);

    expect(
      await screen.findByText("Wallie couldn’t reach Vercel to check the connection. Try again."),
    ).toBeVisible();
    expect(
      screen.queryByText(
        "Couldn’t save the Vercel Sandbox connection. Check the connection details and try again.",
      ),
    ).not.toBeInTheDocument();
    expect(team).toBeInTheDocument();
    expect(project).toBeInTheDocument();
    expect(screen.queryByLabelText("Team ID")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Project ID")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Vercel token")).not.toHaveAttribute("aria-invalid");
    expect(setFlashMessage).not.toHaveBeenCalled();
    expect(onSettingsChange).not.toHaveBeenCalled();

    // Retrying sends the same target again without re-picking it.
    await user.click(connect);
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(4));
    expect(requests.mock.calls.filter(([url]) => url === saveUrl)).toHaveLength(2);
    expect(JSON.parse(String(requests.mock.calls[3]?.[1]?.body))).toMatchObject({
      projectId: "prj_123",
      teamId: "team_123",
    });
  });

  it("keeps generic copy for an unrecognized save failure and never echoes server text", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_123", name: "Runner" }] }))
      .mockResolvedValueOnce(
        Response.json(
          { error: "Vercel project validation failed with status 503." },
          { status: 400 },
        ),
      );
    const { onSettingsChange } = renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    await pasteToken(user);
    const project = await screen.findByRole("combobox", { name: "Project" });

    await user.click(screen.getByRole("button", { name: "Connect Vercel Sandbox" }));

    expect(
      await screen.findByText(
        "Couldn’t save the Vercel Sandbox connection. Check the connection details and try again.",
      ),
    ).toBeVisible();
    expect(project).toBeInTheDocument();
    expect(screen.queryByLabelText("Project ID")).not.toBeInTheDocument();
    expect(screen.queryByText(/status 503/)).not.toBeInTheDocument();
    expect(onSettingsChange).not.toHaveBeenCalled();
  });

  it("puts a rejected token's error on the token field", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ error: "Vercel rejected the token or team access." }, { status: 422 }),
    );
    renderSection({ variant: "onboarding" });
    await openVercelForm(user);
    await user.click(screen.getByRole("button", { name: "Enter IDs instead" }));
    const token = await pasteToken(user);
    await user.type(screen.getByLabelText("Team ID"), "team_123");
    await user.type(screen.getByLabelText("Project ID"), "prj_123");
    await user.click(screen.getByRole("button", { name: "Connect Vercel Sandbox" }));

    await waitFor(() => expect(token).toHaveAttribute("aria-invalid", "true"));
    expect(token).toHaveAccessibleDescription(
      expect.stringContaining("Vercel rejected the token or team access. Check both"),
    );
  });

  it("retries a failed team lookup without retyping the token", async () => {
    const user = userEvent.setup();
    const requests = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ error: "Unavailable." }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ teams: [northwind] }))
      .mockResolvedValueOnce(Response.json({ projects: [{ id: "prj_123", name: "Runner" }] }));
    renderSection({ variant: "onboarding" });
    const input = await openVercelForm(user);
    await pasteToken(user);

    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("combobox", { name: "Project" })).toHaveTextContent(
      "Runner · northwind",
    );
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(requests).toHaveBeenCalledTimes(3);
    expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual({
      token: syntheticToken,
    });
  });

  it("never shows a token echoed back by the server", async () => {
    const user = userEvent.setup();
    const echoed = { error: `Bad token ${syntheticToken}` };
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(echoed, { status: 502 }))
      .mockResolvedValueOnce(Response.json(echoed, { status: 422 }));
    renderSection({ variant: "onboarding" });
    const input = await openVercelForm(user);
    await pasteToken(user);

    expect(
      await screen.findByText(
        "Couldn’t load teams for this token. Check the token, or enter IDs instead.",
      ),
    ).toBeVisible();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByRole("button", { name: "Connect Vercel Sandbox" }),
    ).toHaveAccessibleDescription("Check the token, or enter IDs instead.");
    expect(document.body.textContent).not.toContain(syntheticToken);

    await user.click(screen.getByRole("button", { name: "Enter IDs instead" }));
    await user.type(screen.getByLabelText("Team ID"), "team_123");
    await user.type(screen.getByLabelText("Project ID"), "prj_123");
    await user.click(screen.getByRole("button", { name: "Connect Vercel Sandbox" }));
    expect(
      await screen.findByText(
        "Couldn’t save the Vercel Sandbox connection. Check the connection details and try again.",
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain(syntheticToken);
  });
});

describe("SandboxProviderSection disconnect confirmation", () => {
  it("requires selecting an inactive provider and restores focus after keyboard dismissal", async () => {
    const user = userEvent.setup();
    renderSection({
      settings: sandboxSettings({ e2b: e2bConnection, vercel: vercelConnection }),
    });

    expect(screen.queryByRole("button", { name: "Disconnect E2B" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Disconnect Vercel Sandbox" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    const trigger = screen.getByRole("button", { name: "Disconnect E2B" });
    await user.click(trigger);

    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect E2B?" });
    expect(dialog).toHaveAccessibleDescription(
      "This removes the saved E2B connection. The workspace default stays Vercel Sandbox. Factories using E2B will need a working connection to run.",
    );
    expect((await axe.run(document.body, axeOptions)).violations).toEqual([]);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("blocks dismissal while pending, then clears only the disconnected provider", async () => {
    const user = userEvent.setup();
    const settings = sandboxSettings({ e2b: e2bConnection, vercel: vercelConnection });
    let resolveRequest: ((response: Response) => void) | undefined;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const { onSettingsChange, setFlashMessage } = renderSection({ settings });

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    const trigger = screen.getByRole("button", { name: "Disconnect E2B" });
    await user.click(trigger);
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect E2B?" });
    await user.click(within(dialog).getByRole("button", { name: "Disconnect E2B" }));

    expect(await screen.findByRole("button", { name: "Disconnecting…" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog", { name: "Disconnect E2B?" })).toBeVisible();

    resolveRequest?.(
      new Response(JSON.stringify({ connection: null }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: "Disconnect E2B?" })).toBeNull(),
    );

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/sandbox-connections/e2b`,
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(onSettingsChange).toHaveBeenCalledWith({
      ...settings,
      connections: { ...settings.connections, e2b: null },
    });
    expect(setFlashMessage).toHaveBeenCalledWith({ kind: "success", text: "E2B disconnected." });
    expect(trigger).toHaveFocus();
  });

  it.each([
    ["no other connection", {}],
    ["another connection that failed", { e2b: { ...e2bConnection, status: "error" as const } }],
  ])("disconnects the workspace default with %s", async (_, others) => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ connection: null }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    renderSection({
      settings: sandboxSettings({ vercel: vercelConnection, ...others }),
      stateful: true,
    });

    expect(screen.queryByText(/before disconnecting this one/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect Vercel Sandbox" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect Vercel Sandbox?" });
    expect(dialog).toHaveAccessibleDescription(
      "This removes the saved Vercel Sandbox connection. Wallie can’t run sessions in this workspace until you connect a sandbox provider again.",
    );
    await user.click(within(dialog).getByRole("button", { name: "Disconnect Vercel Sandbox" }));

    expect(await screen.findByRole("heading", { name: "Connect Vercel Sandbox" })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/workspaces/${workspaceId}/sandbox-connections/vercel`,
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(screen.getByText("No sandbox connected")).toBeInTheDocument();
  });

  it("keeps a failed disconnect visible and retryable", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Connection changed. Retry." }), {
          headers: { "content-type": "application/json" },
          status: 409,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ connection: null }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
      );
    const { onSettingsChange, setFlashMessage } = renderSection({
      settings: sandboxSettings({ daytona: daytonaConnection, vercel: vercelConnection }),
    });

    await user.click(screen.getByRole("radio", { name: /Daytona/ }));
    await user.click(screen.getByRole("button", { name: "Disconnect Daytona" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect Daytona?" });
    await user.click(within(dialog).getByRole("button", { name: "Disconnect Daytona" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Couldn’t disconnect the sandbox. Set another provider as the workspace default first if this is your default.",
    );
    expect(screen.getByRole("alertdialog", { name: "Disconnect Daytona?" })).toBeVisible();
    expect(setFlashMessage).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Disconnect Daytona" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onSettingsChange).toHaveBeenCalledOnce();
  });
});

describe("SandboxProviderSection saved connections", () => {
  it("shows masked previews, dates, and provider metadata without secret inputs", async () => {
    const user = userEvent.setup();
    renderSection({
      settings: sandboxSettings({
        daytona: daytonaConnection,
        e2b: e2bConnection,
        vercel: vercelConnection,
      }),
    });

    expect(screen.getByRole("heading", { level: 2, name: "Sandbox connections" })).toBeVisible();
    const heading = screen.getByRole("heading", { name: "Vercel Sandbox connected" });
    const replaceConnection = screen.getByRole("button", { name: "Replace connection" });
    const disconnectGuidance = screen.getByText(
      "Set another connected provider as the workspace default before disconnecting this one.",
    );
    const header = heading.parentElement?.parentElement;

    expect(heading).toBeVisible();
    expect(screen.queryByRole("link", { name: "Go to sandbox check" })).not.toBeInTheDocument();
    expect(header).toContainElement(replaceConnection);
    expect(header).not.toContainElement(disconnectGuidance);
    expect(screen.getByText("vca_…1234")).toBeVisible();
    expect(screen.getByText(updatedLabel)).toBeVisible();
    expect(screen.getByText("Project: wallie-sandboxes")).toBeVisible();
    expect(screen.queryByText("Connection details")).toBeNull();
    expect(screen.getByText("Team ID")).toBeVisible();
    expect(screen.getByText("team_123")).toBeVisible();
    expect(screen.getByText("Project ID")).toBeVisible();
    expect(screen.getByText("prj_123")).toBeVisible();
    expect(screen.queryByLabelText("Vercel token")).not.toBeInTheDocument();
    expect(disconnectGuidance).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Disconnect Vercel Sandbox" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Set as workspace default" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    expect(screen.getByRole("heading", { name: "E2B connected" })).toBeVisible();
    expect(screen.getByText("e2b_…1234")).toBeVisible();
    expect(screen.getAllByText(updatedLabel).length).toBeGreaterThan(0);
    expect(screen.queryByText("Team ID")).not.toBeInTheDocument();
    expect(screen.queryByText("API URL")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set as workspace default" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Disconnect E2B" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Go to sandbox check" })).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "Set another connected provider as the workspace default before disconnecting this one.",
      ),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Daytona/ }));
    expect(screen.getByRole("heading", { name: "Daytona connected" })).toBeVisible();
    expect(screen.getByText("daytona_…1234")).toBeVisible();
    expect(screen.getByText("API URL")).toBeVisible();
    expect(screen.getByText("https://app.daytona.io/api")).toBeVisible();
    expect(screen.getByText("Target")).toBeVisible();
    expect(screen.getByText("us")).toBeVisible();
    expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set as workspace default" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Disconnect Daytona" })).toBeEnabled();
  });

  it("keeps an unconfigured provider on its initial connection form", async () => {
    const user = userEvent.setup();
    renderSection({ settings: sandboxSettings({ vercel: vercelConnection }) });

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    expect(screen.getByRole("heading", { name: "Connect E2B" })).toBeVisible();
    expect(screen.getByLabelText("API key")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save connection" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Replace connection" })).not.toBeInTheDocument();
  });

  it("replaces a saved connection in place and can cancel without mutation", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderSection({ settings: sandboxSettings({ vercel: vercelConnection }) });

    await user.click(screen.getByRole("button", { name: "Replace connection" }));
    expect(
      screen.getByRole("heading", { name: "Replace the Vercel Sandbox connection" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Vercel Sandbox connected" }),
    ).not.toBeInTheDocument();
    const token = await screen.findByLabelText("Vercel token");
    expect(token).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Enter IDs instead" }));
    expect(screen.getByLabelText("Team ID")).toHaveValue("team_123");
    expect(screen.getByLabelText("Project ID")).toHaveValue("prj_123");
    expect(screen.getByRole("button", { name: "Connect Vercel Sandbox" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();

    await user.type(token, "secret-should-not-leak");
    await user.clear(screen.getByLabelText("Team ID"));
    await user.type(screen.getByLabelText("Team ID"), "team_draft");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("heading", { name: "Vercel Sandbox connected" })).toBeVisible();
    expect(screen.getByText("vca_…1234")).toBeVisible();
    expect(screen.getByText("team_123")).toBeVisible();
    expect(screen.queryByText("team_draft")).not.toBeInTheDocument();
    expect(screen.queryByText("secret-should-not-leak")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Vercel token")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Replace connection" }));
    expect(await screen.findByLabelText("Vercel token")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Enter IDs instead" }));
    expect(screen.getByLabelText("Team ID")).toHaveValue("team_123");
  });

  it("returns to an updated summary after a successful replacement", async () => {
    const user = userEvent.setup();
    const updatedConnection = {
      ...vercelConnection,
      projectId: "prj_new",
      teamId: "team_new",
      tokenPreview: "vca_…9999",
      updatedAt: "2026-08-15T18:00:00.000Z",
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ connection: updatedConnection }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    renderSection({ settings: sandboxSettings({ vercel: vercelConnection }), stateful: true });

    await user.click(screen.getByRole("button", { name: "Replace connection" }));
    await user.click(await screen.findByRole("button", { name: "Enter IDs instead" }));
    await user.type(screen.getByLabelText("Vercel token"), "vca_new");
    await user.clear(screen.getByLabelText("Team ID"));
    await user.type(screen.getByLabelText("Team ID"), "team_new");
    await user.clear(screen.getByLabelText("Project ID"));
    await user.type(screen.getByLabelText("Project ID"), "prj_new");
    await user.click(screen.getByRole("button", { name: "Connect Vercel Sandbox" }));

    expect(await screen.findByRole("heading", { name: "Vercel Sandbox connected" })).toBeVisible();
    expect(screen.getByText("vca_…9999")).toBeVisible();
    expect(screen.getByText("team_new")).toBeVisible();
    expect(screen.getByText("prj_new")).toBeVisible();
    expect(screen.getByText("Updated Aug 15, 2026")).toBeVisible();
    expect(screen.queryByLabelText("Vercel token")).not.toBeInTheDocument();
    expect(screen.queryByText("vca_new")).not.toBeInTheDocument();
  });

  it("shows the factory checks for the connected provider and its new revision after a replacement", async () => {
    const user = userEvent.setup();
    const connectionChecks = vi.fn<SandboxConnectionChecksRenderer>(
      ({ active, connectionRevision, provider }) => (
        <p data-testid="factory-checks">
          {provider}:{connectionRevision}:{active ? "default" : "other"}
        </p>
      ),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ connection: { ...e2bConnection, connectionRevision: "revision-e2b-2" } }),
    );
    renderSection({
      connectionChecks,
      settings: sandboxSettings({ e2b: e2bConnection, vercel: vercelConnection }),
      stateful: true,
    });

    expect(screen.getByTestId("factory-checks")).toHaveTextContent(
      "vercel:revision-vercel:default",
    );
    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    expect(screen.getByTestId("factory-checks")).toHaveTextContent("e2b:revision-e2b:other");

    await user.click(screen.getByRole("button", { name: "Replace connection" }));
    expect(screen.queryByTestId("factory-checks")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("API key"), "e2b_new");
    await user.click(screen.getByRole("button", { name: "Save connection" }));

    expect(await screen.findByTestId("factory-checks")).toHaveTextContent(
      "e2b:revision-e2b-2:other",
    );
    expect(connectionChecks).toHaveBeenLastCalledWith({
      active: false,
      connectionRevision: "revision-e2b-2",
      provider: "e2b",
      providerLabel: "E2B",
    });
  });

  it("never shows factory checks during onboarding or for a connection in error", async () => {
    const user = userEvent.setup();
    const connectionChecks = vi.fn(() => <p data-testid="factory-checks" />);
    renderSection({
      connectionChecks,
      settings: sandboxSettings({ vercel: vercelConnection }),
      variant: "onboarding",
    });
    expect(screen.queryByTestId("factory-checks")).not.toBeInTheDocument();
    cleanup();

    renderSection({
      connectionChecks,
      settings: sandboxSettings({
        e2b: { ...e2bConnection, status: "error" as const },
        vercel: vercelConnection,
      }),
    });
    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    expect(screen.queryByTestId("factory-checks")).not.toBeInTheDocument();
    expect(connectionChecks).toHaveBeenCalledTimes(1);
  });

  it("activates a connected non-active provider without a reload", async () => {
    const user = userEvent.setup();
    const settings = sandboxSettings({ e2b: e2bConnection, vercel: vercelConnection });
    const activated: SandboxSettingsResponse = {
      ...settings,
      activeProvider: "e2b",
      revision: 2,
      updatedAt: timestamp,
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(activated), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    const { onSettingsChange, setFlashMessage } = renderSection({ settings, stateful: true });

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    await user.click(screen.getByRole("button", { name: "Set as workspace default" }));

    await waitFor(() => expect(onSettingsChange).toHaveBeenCalledWith(activated));
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "success",
      text: "E2B is now the workspace default.",
    });
    expect(
      screen.getByText(
        "Set another connected provider as the workspace default before disconnecting this one.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Disconnect E2B" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Set as workspace default" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Vercel Sandbox/ }));
    expect(screen.getByRole("button", { name: "Set as workspace default" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Disconnect Vercel Sandbox" })).toBeEnabled();
  });

  it("clears a disconnected provider back to the unconfigured form", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ connection: null }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    );
    renderSection({
      settings: sandboxSettings({ e2b: e2bConnection, vercel: vercelConnection }),
      stateful: true,
    });

    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    await user.click(screen.getByRole("button", { name: "Disconnect E2B" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect E2B?" });
    await user.click(within(dialog).getByRole("button", { name: "Disconnect E2B" }));

    expect(await screen.findByRole("heading", { name: "Connect E2B" })).toBeVisible();
    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.queryByRole("heading", { name: "E2B connected" })).not.toBeInTheDocument();
    expect(screen.queryByText("e2b_…1234")).not.toBeInTheDocument();
  });

  it("hides management actions when the viewer cannot manage the workspace", async () => {
    const user = userEvent.setup();
    renderSection({
      canManage: false,
      settings: sandboxSettings({ e2b: e2bConnection, vercel: vercelConnection }),
    });

    expect(screen.getByRole("heading", { name: "Vercel Sandbox connected" })).toBeVisible();
    expect(screen.getByText("vca_…1234")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Replace connection" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Vercel token")).not.toBeInTheDocument();

    // Only a connection that isn't the default can be made the default or disconnected.
    await user.click(screen.getByRole("radio", { name: /E2B/ }));
    expect(screen.getByRole("heading", { name: "E2B connected" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Set as workspace default" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Disconnect E2B" })).toBeNull();
  });
});
