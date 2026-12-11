// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AgentConfigSection } from "@/features/settings/agent-config-section";
import { ExecutionPolicySection } from "@/features/settings/execution-policy-section";
import {
  FactorySettingsPanel,
  FactorySettingsProvider,
} from "@/features/settings/factory-settings";
import {
  factorySettingsCommandSchema,
  type FactorySettingsCommand,
  type FactorySettingsSnapshot,
} from "@/lib/factory-definitions/settings-contracts";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const defaultFactoryId = "00000000-0000-4000-8000-000000000009";
const firstDraft = { id: "00000000-0000-4000-8000-000000000002", digest: "a".repeat(64) };
const secondDraft = { id: "00000000-0000-4000-8000-000000000003", digest: "b".repeat(64) };
const acceptedDraft = { id: "00000000-0000-4000-8000-000000000004", digest: "c".repeat(64) };
const published = { id: "00000000-0000-4000-8000-000000000005", digest: "d".repeat(64) };

const first: FactorySettingsSnapshot = {
  activationNumber: 1,
  published,
  draft: firstDraft,
  repositoryId: "00000000-0000-4000-8000-000000000006",
  publishedStages: [],
  pipeline: {
    id: "00000000-0000-4000-8000-000000000007",
    name: "Pipeline",
    isDefault: true,
    operatingRulesMd: "",
    stages: [],
    archivedStages: [],
  },
  agent: {
    provider: "codex",
    model: "gpt-5.5",
    effort: null,
    concurrencyLimit: 1,
    stallTimeoutMs: 900_000,
    maxRetries: 3,
  },
  executionPolicy: {
    version: 1,
    maxRepairAttempts: 2,
    maxExecutionMs: 3_600_000,
    maxTotalTokens: null,
    maxCostUsd: null,
  },
  deliveryPolicy: null,
  sandboxProvider: "vercel",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSettings() {
  return render(
    <FactorySettingsProvider canManage workspaceId={workspaceId}>
      <FactorySettingsPanel defaultFactoryId={defaultFactoryId} workspaceSlug="demo" />
      <AgentConfigSection
        canManage
        extraContent={<ExecutionPolicySection canManage workspaceId={workspaceId} />}
        initialAgentConfig={{}}
        setFlashMessage={vi.fn()}
        workspaceId={workspaceId}
        workspaceSlug="demo"
      />
    </FactorySettingsProvider>,
  );
}

function runtimeDraftSaveButton() {
  const buttons = screen
    .getAllByRole("button", { name: /^Save to draft$/u })
    .filter((button) => !button.closest("form"));
  expect(buttons).toHaveLength(1);
  return buttons[0]!;
}

function stubFactorySettings(
  handle: (command: FactorySettingsCommand | null) => Response | Promise<Response>,
) {
  const api = `/api/workspaces/${workspaceId}/factory-definition`;
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (url !== `${api}/settings`) return new Response(null, { status: 404 });

    const command =
      init?.method === "POST"
        ? factorySettingsCommandSchema.parse(JSON.parse(String(init.body)))
        : null;
    return handle(command);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function draftReviewLink(draftId: string) {
  return `/w/demo/settings/factory-definition?factory=${defaultFactoryId}&draft=${draftId}&reviewActivation=1#candidate-tests`;
}

const review = () => screen.queryByRole("link", { name: "Review and test saved draft" });

it("saves two sections edited in the same tab and hands off their combined draft", async () => {
  let snapshot = first;
  const commands: FactorySettingsCommand[] = [];
  stubFactorySettings((command) => {
    if (!command) return Response.json({ snapshot });
    commands.push(command);
    const draftId = command.action === "publish" ? command.draftId : command.expectedDraftId;
    if (
      draftId !== snapshot.draft?.id ||
      command.expectedActivationNumber !== snapshot.activationNumber
    ) {
      return Response.json({ error: "Draft changed." }, { status: 409 });
    }
    if (command.action === "publish") throw new Error("Settings must not publish");
    if (command.patch.kind === "agent") {
      snapshot = { ...snapshot, agent: command.patch.agent, draft: secondDraft };
    } else if (command.patch.kind === "execution-policy") {
      snapshot = { ...snapshot, executionPolicy: command.patch.requirements, draft: acceptedDraft };
    } else {
      throw new Error("Unexpected patch");
    }
    return Response.json({ snapshot });
  });

  renderSettings();

  const model = await screen.findByRole("textbox", { name: "Model" });
  const repairs = () => screen.getByRole("spinbutton", { name: /^Maximum repair attempts/ });
  fireEvent.change(model, { target: { value: "gpt-local" } });
  fireEvent.change(repairs(), { target: { value: "8" } });

  fireEvent.click(runtimeDraftSaveButton());
  await waitFor(() => expect(commands).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Reload configuration" })).toBeEnabled(),
  );
  expect(screen.queryByText("Revision details")).toBeNull();
  expect(screen.queryByText(secondDraft.digest)).toBeNull();
  expect(repairs()).toHaveValue(8);
  expect(review()).not.toBeInTheDocument();

  fireEvent.click(
    within(screen.getByRole("form", { name: "Execution policy" })).getByRole("button", {
      name: "Save to draft",
    }),
  );
  await waitFor(() => expect(commands).toHaveLength(2));
  expect(commands[0]).toMatchObject({
    action: "save",
    expectedDraftId: firstDraft.id,
    patch: { kind: "agent", agent: { model: "gpt-local" } },
  });
  expect(commands[1]).toMatchObject({
    action: "save",
    expectedDraftId: secondDraft.id,
    patch: { kind: "execution-policy", requirements: { maxRepairAttempts: 8 } },
  });
  await waitFor(() => expect(review()).toHaveAttribute("href", draftReviewLink(acceptedDraft.id)));
  expect(screen.queryByText(acceptedDraft.digest)).toBeNull();
  expect(commands).toHaveLength(2);
  expect(screen.getByRole("textbox", { name: "Model" })).toHaveValue("gpt-local");
  expect(repairs()).toHaveValue(8);
});

it("keeps a conflict when another dirty section changed before the first draft was saved", async () => {
  const initial = { ...first, activationNumber: 0, published: null, draft: null };
  stubFactorySettings((command) => {
    if (!command) return Response.json({ snapshot: initial });
    if (command.action !== "save" || command.patch.kind !== "execution-policy") {
      throw new Error("Unexpected command");
    }
    return Response.json({
      snapshot: {
        ...initial,
        draft: secondDraft,
        agent: { ...initial.agent, model: "gpt-new-base" },
        executionPolicy: command.patch.requirements,
      },
    });
  });

  renderSettings();

  const model = await screen.findByRole("textbox", { name: "Model" });
  const repairs = screen.getByRole("spinbutton", { name: /^Maximum repair attempts/ });
  fireEvent.change(model, { target: { value: "gpt-local" } });
  fireEvent.change(repairs, { target: { value: "8" } });
  fireEvent.click(
    within(screen.getByRole("form", { name: "Execution policy" })).getByRole("button", {
      name: "Save to draft",
    }),
  );

  expect(await screen.findByRole("button", { name: "Discard coding agent edits" })).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "Model" })).toHaveValue("gpt-local");
  expect(review()).not.toBeInTheDocument();
});

it("preserves two dirty sections on reload and saves only against the version each section opened", async () => {
  const newer: FactorySettingsSnapshot = {
    ...first,
    draft: secondDraft,
    agent: { ...first.agent, model: "gpt-5.6" },
  };
  let snapshot = first;
  const commands: FactorySettingsCommand[] = [];
  stubFactorySettings((command) => {
    if (!command) return Response.json({ snapshot });
    commands.push(command);
    if (command.action === "save") {
      if (command.expectedDraftId !== secondDraft.id) {
        return Response.json({ error: "Draft changed." }, { status: 409 });
      }
      if (command.patch.kind !== "agent") throw new Error("Unexpected patch");
      snapshot = { ...newer, agent: command.patch.agent, draft: acceptedDraft };
    } else throw new Error("Settings must not publish");
    return Response.json({ snapshot });
  });

  renderSettings();

  const model = await screen.findByRole("textbox", { name: "Model" });
  const repairs = screen.getByRole("spinbutton", { name: /^Maximum repair attempts/ });
  expect(model).toHaveValue("gpt-5.5");
  expect(repairs).toHaveValue(2);
  expect(review()).toHaveAttribute("href", draftReviewLink(firstDraft.id));
  fireEvent.change(model, { target: { value: "gpt-local" } });
  fireEvent.change(repairs, { target: { value: "8" } });
  expect(review()).not.toBeInTheDocument();

  snapshot = newer;
  const reloadButton = screen.getByRole("button", { name: "Reload configuration" });
  fireEvent.click(reloadButton);
  await waitFor(() => expect(reloadButton).toBeEnabled());
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: /Discard .* edits/ })).toHaveLength(2),
  );
  expect(screen.queryByText(secondDraft.digest)).toBeNull();
  expect(model).toHaveValue("gpt-local");
  expect(repairs).toHaveValue(8);

  fireEvent.click(
    within(screen.getByRole("form", { name: "Execution policy" })).getByRole("button", {
      name: "Save to draft",
    }),
  );
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({
    action: "save",
    expectedActivationNumber: 1,
    expectedDraftId: firstDraft.id,
    patch: { kind: "execution-policy", requirements: { maxRepairAttempts: 8 } },
  });
  await waitFor(() => expect(runtimeDraftSaveButton()).toBeEnabled());

  fireEvent.click(screen.getByRole("button", { name: "Discard coding agent edits" }));
  expect(model).toHaveValue("gpt-5.6");
  expect(repairs).toHaveValue(8);
  fireEvent.change(model, { target: { value: "gpt-reapplied" } });
  fireEvent.click(runtimeDraftSaveButton());
  await waitFor(() => expect(commands).toHaveLength(2));
  await waitFor(() => expect(reloadButton).toBeEnabled());
  expect(screen.queryByText(acceptedDraft.digest)).toBeNull();
  expect(commands[1]).toMatchObject({
    action: "save",
    expectedActivationNumber: 1,
    expectedDraftId: secondDraft.id,
    patch: { kind: "agent", agent: { model: "gpt-reapplied" } },
  });
  expect(repairs).toHaveValue(8);
  expect(review()).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Discard execution policy edits" }));
  expect(screen.getByRole("spinbutton", { name: /^Maximum repair attempts/ })).toHaveValue(2);
  expect(review()).toHaveAttribute("href", draftReviewLink(acceptedDraft.id));
  expect(commands).toHaveLength(2);
});

it("waits for an outstanding save and does not request candidate eligibility from Settings", async () => {
  const save = Promise.withResolvers<Response>();
  const fetch = stubFactorySettings((command) => {
    if (!command) return Response.json({ snapshot: first });
    if (command.action !== "save" || command.patch.kind !== "agent")
      throw new Error("Unexpected command");
    return save.promise;
  });
  renderSettings();

  const model = await screen.findByRole("textbox", { name: "Model" });
  expect(review()).toHaveAttribute("href", draftReviewLink(firstDraft.id));
  expect(screen.queryByRole("button", { name: "Publish draft" })).not.toBeInTheDocument();

  fireEvent.change(model, { target: { value: "gpt-local" } });
  expect(review()).not.toBeInTheDocument();
  fireEvent.click(runtimeDraftSaveButton());
  expect(screen.getByText("Wait for your changes to finish before opening Factory.")).toBeVisible();
  expect(review()).not.toBeInTheDocument();
  save.resolve(
    Response.json({
      snapshot: { ...first, agent: { ...first.agent, model: "gpt-local" }, draft: secondDraft },
    }),
  );
  await waitFor(() => expect(review()).toHaveAttribute("href", draftReviewLink(secondDraft.id)));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    Array(2).fill(`/api/workspaces/${workspaceId}/factory-definition/settings`),
  );
});

it("loads and saves an explicit factory through its own endpoint and keeps the 409 conflict", async () => {
  const factoryId = "00000000-0000-4000-8000-00000000000a";
  const scoped = `/api/workspaces/${workspaceId}/factories/${factoryId}/definition/settings`;
  const commands: FactorySettingsCommand[] = [];
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (url !== scoped) return new Response(null, { status: 404 });
    if (init?.method !== "POST") return Response.json({ snapshot: first });
    commands.push(factorySettingsCommandSchema.parse(JSON.parse(String(init.body))));
    return Response.json({ error: "Draft changed." }, { status: 409 });
  });
  vi.stubGlobal("fetch", fetch);

  render(
    <FactorySettingsProvider canManage factoryId={factoryId} workspaceId={workspaceId}>
      <ExecutionPolicySection canManage workspaceId={workspaceId} />
    </FactorySettingsProvider>,
  );

  const repairs = await screen.findByRole("spinbutton", { name: /^Maximum repair attempts/ });
  fireEvent.change(repairs, { target: { value: "5" } });
  fireEvent.click(
    within(screen.getByRole("form", { name: "Execution policy" })).getByRole("button", {
      name: "Save to draft",
    }),
  );
  expect(
    await screen.findByText("Factory settings changed. Reload to review the latest draft."),
  ).toBeVisible();
  expect(commands).toEqual([
    {
      action: "save",
      expectedActivationNumber: first.activationNumber,
      expectedDraftId: firstDraft.id,
      patch: {
        kind: "execution-policy",
        requirements: expect.objectContaining({ maxRepairAttempts: 5 }),
      },
    },
  ]);
  expect(repairs).toHaveValue(5);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([scoped, scoped]);
});
