// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { WorkspaceSecretsPanel } from "@/features/settings/secrets-section";
import type { FlashMessage } from "@/features/settings/settings-types";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const timestamp = "2026-07-17T12:00:00.000Z";
const axeOptions = { rules: { "color-contrast": { enabled: false } } };

function preview(key: string, valuePreview = "••••5678"): WorkspaceSecretPreview {
  return {
    createdAt: timestamp,
    createdByMemberId: "owner-1",
    id: `${key.toLowerCase()}-secret`,
    key,
    updatedAt: timestamp,
    valuePreview,
    workspaceId,
  };
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPanel({
  canManage = true,
  initialSecrets = [preview("DEPLOY_TOKEN")],
}: { canManage?: boolean; initialSecrets?: WorkspaceSecretPreview[] } = {}) {
  const setFlashMessage = vi.fn<(message: FlashMessage) => void>();

  function Harness() {
    const [secrets, setSecrets] = useState(initialSecrets);
    return (
      <OverlayProvider>
        <WorkspaceSecretsPanel
          canManage={canManage}
          isLoadingSecrets={false}
          secrets={secrets}
          setFlashMessage={setFlashMessage}
          setSecrets={setSecrets}
          workspaceId={workspaceId}
        />
      </OverlayProvider>
    );
  }

  const view = render(<Harness />);
  return { setFlashMessage, view };
}

function stubSaveEndpoint(response?: () => Promise<Response>) {
  const fetchMock = vi.fn((_url: string, init: RequestInit) => {
    if (response) return response();
    const { key } = JSON.parse(String(init.body)) as { key: string };
    return Promise.resolve(Response.json({ secret: preview(key, "...value") }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("WorkspaceSecretsPanel", () => {
  it("lays out name, value, and save as one compact form with stable accessible names", () => {
    renderPanel();

    const name = screen.getByLabelText("Secret name");
    const value = screen.getByLabelText("Secret value");
    const save = screen.getByRole("button", { name: "Save secret" });
    const form = name.closest("form");

    expect(form).not.toBeNull();
    expect(form).toContainElement(value);
    expect(form).toContainElement(save);
    expect(save).toHaveAttribute("type", "submit");
    expect(name).toHaveAttribute("placeholder", "SERVICE_API_KEY…");
    expect(value.tagName).toBe("TEXTAREA");
    expect(value).toHaveAttribute("rows", "1");
    expect(value.className).toContain("[field-sizing:content]");
    expect(value.className).not.toContain("min-h-28");
  });

  it("submits on Enter with the normalized key and clears the fields", async () => {
    const user = userEvent.setup();
    const fetchMock = stubSaveEndpoint();
    const { setFlashMessage } = renderPanel();
    const name = screen.getByLabelText("Secret name");
    const value = screen.getByLabelText("Secret value");

    await user.type(value, "fixture-only-value");
    await user.type(name, "  service_token  {Enter}");

    await waitFor(() => expect(name).toHaveValue(""));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/secrets");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      key: "SERVICE_TOKEN",
      value: "fixture-only-value",
      workspaceId,
    });
    expect(value).toHaveValue("");
    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "success",
      text: "Saved SERVICE_TOKEN.",
    });
    const list = screen.getByRole("button", { name: "Delete DEPLOY_TOKEN" }).closest("ul")!;
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.querySelector("p")?.textContent),
    ).toEqual(["DEPLOY_TOKEN", "SERVICE_TOKEN"]);
  });

  it("keeps newlines in multi-line values", async () => {
    const user = userEvent.setup();
    const fetchMock = stubSaveEndpoint();
    renderPanel();
    const pem = "-----BEGIN KEY-----\nAAAA\nBBBB\n-----END KEY-----";

    await user.type(screen.getByLabelText("Secret name"), "SIGNING_KEY");
    await user.click(screen.getByLabelText("Secret value"));
    await user.paste(pem);
    await user.click(screen.getByRole("button", { name: "Save secret" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body)).value).toBe(pem);
  });

  it("reserves the Linear key without sending a request", async () => {
    const user = userEvent.setup();
    const fetchMock = stubSaveEndpoint();
    renderPanel();
    const name = screen.getByLabelText("Secret name");

    await user.type(screen.getByLabelText("Secret value"), "fixture-only-value");
    await user.type(name, "  lInEaR_aPi_KeY  {Enter}");

    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription("Save the Linear API key in Integrations → Linear.");
    expect(screen.getByRole("link", { name: "Integrations → Linear" })).toHaveAttribute(
      "href",
      "#linear",
    );
    expect(screen.getByRole("button", { name: "Save secret" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for both a name and a value", async () => {
    const user = userEvent.setup();
    const fetchMock = stubSaveEndpoint();
    const { setFlashMessage } = renderPanel();

    await user.type(screen.getByLabelText("Secret name"), "SERVICE_TOKEN{Enter}");

    expect(setFlashMessage).toHaveBeenCalledWith({
      kind: "error",
      text: "Enter a secret name and value.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("disables the form and shows progress while saving", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    stubSaveEndpoint(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(Response.json({ secret: preview("SERVICE_TOKEN") }));
        }),
    );
    renderPanel();
    const name = screen.getByLabelText("Secret name");
    const value = screen.getByLabelText("Secret value");

    await user.type(value, "fixture-only-value");
    await user.type(name, "SERVICE_TOKEN{Enter}");

    const save = screen.getByRole("button", { name: "Saving…" });
    expect(save).toBeDisabled();
    expect(name).toBeDisabled();
    expect(value).toBeDisabled();

    await act(async () => release());
    await waitFor(() => expect(screen.getByRole("button", { name: "Save secret" })).toBeEnabled());
  });

  it("tells managers that every run receives workspace secrets as environment variables", () => {
    renderPanel();

    expect(
      screen.getByText(
        "Every run in this workspace gets these as environment variables, whoever started it: the agent, the setup commands it runs and validation commands. Values of 8 or more characters are redacted from run output. Reserved names, such as PATH, GITHUB_TOKEN and agent provider keys, are never passed.",
      ),
    ).toBeVisible();
  });

  it("explains in the empty state which integrations use workspace secrets", () => {
    renderPanel({ initialSecrets: [] });

    expect(
      screen.getByText(
        "Add a key above when your dev setup, a connector or a factory binding needs one. Wallie keeps it encrypted for this workspace.",
      ),
    ).toBeVisible();
  });

  it("marks saved secrets whose reserved names are never passed to runs", () => {
    renderPanel({
      initialSecrets: [preview("DATABASE_URL"), preview("GITHUB_TOKEN"), preview("OPENAI_API_KEY")],
    });

    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows[0]).not.toContain("not passed to runs");
    expect(rows[1]).toContain("Reserved name, not passed to runs");
    expect(rows[2]).toContain("Reserved name, not passed to runs");
  });

  it("shows members a read-only note instead of the form", () => {
    renderPanel({ canManage: false });

    expect(screen.getByText("Workspace owners and admins can manage secrets.")).toBeVisible();
    expect(
      screen.getByText(/Every run in this workspace gets these as environment variables/),
    ).toBeVisible();
    expect(screen.queryByLabelText("Secret name")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save secret" })).not.toBeInTheDocument();
  });

  it("has no axe violations in the idle and reserved-key states", async () => {
    const user = userEvent.setup();
    const { view } = renderPanel();

    expect((await axe.run(view.container, axeOptions)).violations).toEqual([]);
    await user.type(screen.getByLabelText("Secret name"), "LINEAR_API_KEY");
    expect((await axe.run(view.container, axeOptions)).violations).toEqual([]);
  }, 15_000);
});
