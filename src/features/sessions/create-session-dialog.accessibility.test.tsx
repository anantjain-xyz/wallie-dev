// @vitest-environment jsdom

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { CreateSessionDialogLoading } from "@/components/app-shell/new-session-action";
import {
  getSessionRepositorySnapshot,
  invalidateSessionRepositoryCache,
  loadSessionRepositories,
  resetSessionRepositoryCacheForTests,
} from "@/features/sessions/session-repository-cache";

const clientMocks = vi.hoisted(() => ({
  createSessionFromClient: vi.fn(),
  deletePendingSessionAttachmentFromClient: vi.fn().mockResolvedValue(undefined),
  loadSessionCreationFactoriesFromClient: vi.fn(),
  loadSessionRepositoryOptionsFromClient: vi.fn(),
  uploadSessionAttachmentFromClient: vi.fn(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/w/acme/sessions",
}));
vi.mock("@/features/sessions/client", () => clientMocks);

import { CreateSessionDialog } from "@/features/sessions/create-session-dialog";
import type { SessionCreationScope } from "@/features/sessions/create-session-dialog";
import type { SessionCreationPreview } from "@/features/sessions/pending-session-creation";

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
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:session-image"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetSessionRepositoryCacheForTests();
  document.body.removeAttribute("data-scroll-locked");
  document.body.removeAttribute("style");
});

const linkLinearIssue = { name: "Link Linear issue" } as const;

async function openLinearField(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", linkLinearIssue));
  const field = screen.getByLabelText("Linear issue URL");
  await waitFor(() => expect(field).toHaveFocus());
  return field;
}

describe("factory session composer", () => {
  const workspaceId = "00000000-0000-4000-8000-000000000001";
  const bench = { id: "00000000-0000-4000-8000-000000000010", name: "Bench factory" };
  const central = { id: "00000000-0000-4000-8000-000000000020", name: "Default factory" };
  const digest = "d".repeat(64);
  const repo = { id: "bench-repo", fullName: "example/bench" };
  const stage = { description: "", id: "bench-stage", name: "Qualify", position: 1 };
  const benchOptions = {
    factoryId: bench.id,
    factoryDefinitionDigest: digest,
    linearIssueLinking: false,
    defaultGithubRepositoryId: repo.id,
    pipelineId: "bench-pipeline",
    repositoryOptions: [repo],
    stageOptions: [stage],
  };
  const centralOptions = {
    factoryId: central.id,
    linearIssueLinking: true,
    defaultGithubRepositoryId: "central-repo",
    pipelineId: "central-pipeline",
    repositoryOptions: [{ id: "central-repo", fullName: "example/central" }],
    stageOptions: [{ ...stage, id: "central-stage", name: "Plan" }],
  };
  const renderScope = (creationScope: SessionCreationScope, open = true) => (
    <OverlayProvider>
      <CreateSessionDialog
        creationScope={creationScope}
        onClose={vi.fn()}
        open={open}
        userId="user-1"
        workspaceId={workspaceId}
        workspaceSlug="acme"
      />
    </OverlayProvider>
  );

  beforeEach(() => {
    clientMocks.loadSessionCreationFactoriesFromClient
      .mockReset()
      .mockResolvedValue([bench, central]);
  });

  it("restores the submitted factory with a draft the server rejects in the background", async () => {
    const user = userEvent.setup();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    clientMocks.createSessionFromClient.mockRejectedValueOnce(
      Object.assign(new Error("Choose another repository"), { creationRejected: true }),
    );
    function Harness() {
      const [open, setOpen] = useState(true);
      const [preview, setPreview] = useState<SessionCreationPreview | null>(null);
      return (
        <OverlayProvider>
          <main>{preview?.content ?? <h1>Workspace</h1>}</main>
          <CreateSessionDialog
            creationScope={{ kind: "all" }}
            onClose={() => setOpen(false)}
            onPreviewChange={setPreview}
            onReopen={() => setOpen(true)}
            open={open}
            userId="user-1"
            workspaceId={workspaceId}
            workspaceSlug="acme"
          />
        </OverlayProvider>
      );
    }
    render(<Harness />);

    await user.click(await screen.findByRole("combobox", { name: "Factory" }));
    await user.click(screen.getByRole("option", { name: bench.name }));
    await user.type(screen.getByLabelText("Prompt"), "Measure fixture changes");
    await user.click(screen.getByRole("button", { name: "Start session" }));

    await screen.findByText("Choose another repository");
    expect(screen.getByRole("combobox", { name: "Factory" })).toHaveTextContent(bench.name);
    expect(screen.getByLabelText("Prompt")).toHaveValue("Measure fixture changes");
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2));
    expect(clientMocks.createSessionFromClient).toHaveBeenLastCalledWith(
      expect.objectContaining({ factoryId: bench.id, githubRepositoryId: repo.id }),
    );
  });

  it("waits for a deliberate All choice before fetching options, validating files, or starting", async () => {
    const user = userEvent.setup();
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([bench, central]);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    render(renderScope({ kind: "all" }));

    const picker = await screen.findByRole("combobox", { name: "Factory" });
    expect(picker).toHaveTextContent("Choose a factory");
    const prompt = screen.getByLabelText("Prompt");
    await user.type(prompt, "Measure fixture changes");
    fireEvent.paste(prompt, {
      clipboardData: {
        items: [
          {
            kind: "file",
            type: "image/png",
            getAsFile: () => new File(["proof"], "proof.png", { type: "image/png" }),
          },
        ],
      },
    });
    expect(clientMocks.uploadSessionAttachmentFromClient).not.toHaveBeenCalled();
    const composer = prompt.closest(".ui-composer") as HTMLElement;
    fireEvent.dragEnter(composer, { dataTransfer: { files: [], types: ["Files"] } });
    expect(composer).not.toHaveAttribute("data-drag-active");
    expect(
      fireEvent.drop(prompt, {
        dataTransfer: {
          files: [new File(["proof"], "drop.png", { type: "image/png" })],
          types: ["Files"],
        },
      }),
    ).toBe(false);
    expect(clientMocks.uploadSessionAttachmentFromClient).not.toHaveBeenCalled();
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", linkLinearIssue)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Add images")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Repository" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: bench.name }));
    expect(await screen.findByText(stage.name)).toBeVisible();
    expect(screen.getByText("Repository").parentElement).toHaveTextContent(repo.fullName);
    expect(screen.queryByRole("button", linkLinearIssue)).not.toBeInTheDocument();
    expect(prompt).toHaveValue("Measure fixture changes");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledExactlyOnceWith({
      factoryId: bench.id,
      workspaceId,
    });
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        factoryId: bench.id,
        factoryDefinitionDigest: digest,
        githubRepositoryId: repo.id,
        selectedStageIds: [stage.id],
        promptMd: "Measure fixture changes",
      }),
    );
  });

  it("shows the one eligible factory without a redundant picker and still sends its ID", async () => {
    const user = userEvent.setup();
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([central]);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(centralOptions);
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    render(renderScope({ kind: "all" }));

    expect(await screen.findByText(central.name)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Factory" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", linkLinearIssue)).toBeVisible();
    expect(screen.queryByLabelText("Linear issue URL")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Prompt"), "Start in the only factory");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
      expect.objectContaining({ factoryId: central.id, githubRepositoryId: "central-repo" }),
    );
  });

  it("renders cached singleton options on reopen and requires a choice when the catalog grows", async () => {
    const all = { kind: "all" } as const;
    const user = userEvent.setup();
    const pending = Promise.withResolvers<(typeof bench)[]>();
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([central]);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(centralOptions);
    const view = render(renderScope(all));
    expect(await screen.findByText(central.name)).toBeVisible();
    await user.type(screen.getByLabelText("Prompt"), "Preserve the draft");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start session" })).toBeEnabled(),
    );
    view.rerender(renderScope(all, false));
    clientMocks.loadSessionCreationFactoriesFromClient.mockReturnValue(pending.promise);
    view.rerender(renderScope(all));

    // Reopen renders from the cached catalog while the background refresh is pending.
    expect(screen.queryByText("Loading factories…")).not.toBeInTheDocument();
    expect(screen.getByText(central.name)).toBeVisible();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Preserve the draft");
    expect(screen.getByRole("button", { name: "Start session" })).toBeEnabled();
    expect(screen.getByLabelText("Add images")).toBeInTheDocument();
    expect(await screen.findByRole("button", linkLinearIssue)).toBeVisible();
    await act(async () => pending.resolve([bench, central]));

    expect(await screen.findByRole("combobox", { name: "Factory" })).toHaveTextContent(
      "Choose a factory",
    );
    expect(screen.getByLabelText("Prompt")).toHaveValue("Preserve the draft");
    expect(screen.queryByRole("combobox", { name: "Repository" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
  });

  it.each(["success", "unconfirmed"] as const)(
    "preserves draft files after an earlier scope’s %s response without reusing its upload IDs",
    async (outcome) => {
      const user = userEvent.setup();
      const all = { kind: "all" } as const;
      const pending = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
      const file = new File(["proof"], "proof.png", { type: "image/png" });
      const upload = { fileName: file.name, contentType: file.type, sizeBytes: file.size };
      clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([bench]);
      clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(({ factoryId }) =>
        Promise.resolve(factoryId === central.id ? centralOptions : benchOptions),
      );
      clientMocks.uploadSessionAttachmentFromClient
        .mockResolvedValueOnce({ ...upload, id: "bench-image" })
        .mockResolvedValueOnce({ ...upload, id: "central-image" });
      clientMocks.createSessionFromClient.mockImplementationOnce(() => pending.promise);
      const view = render(renderScope(all));
      await user.upload(await screen.findByLabelText("Add images"), file);
      await screen.findByText(/Ready/);
      await user.type(screen.getByLabelText("Prompt"), "Preserve the draft and its image");
      await user.click(screen.getByRole("button", { name: "Start session" }));
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ factoryId: bench.id, attachmentIds: ["bench-image"] }),
      );

      view.rerender(renderScope(all, false));
      clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([central]);
      view.rerender(renderScope(all));
      expect(await screen.findByText(central.name)).toBeVisible();
      expect(screen.queryByRole("combobox", { name: "Factory" })).not.toBeInTheDocument();
      if (outcome === "success") {
        await act(async () => pending.resolve({ canonicalUrl: "/w/acme/sessions/42", number: 42 }));
        expect(router.push).not.toHaveBeenCalled();
      } else {
        await act(async () => pending.reject(new TypeError("Lost the response")));
        expect(screen.getByText(/A session may already exist/)).toBeVisible();
        expect(screen.queryByText("Check your session request")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Retry original request" })).toBeDisabled();
        await user.click(await screen.findByRole("button", { name: "Use draft in this factory" }));
      }

      expect(screen.getByLabelText("Prompt")).toHaveValue("Preserve the draft and its image");
      expect(screen.getByText(/Will reupload/)).toBeVisible();
      expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledOnce();
      await user.click(screen.getByRole("button", { name: "Start session" }));
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce();
      await screen.findByText(/Ready/);
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenNthCalledWith(2, {
        file,
        workspaceId,
      });
      clientMocks.createSessionFromClient.mockResolvedValueOnce({
        canonicalUrl: "/w/acme/sessions/43",
        number: 43,
      });
      await user.click(screen.getByRole("button", { name: "Start session" }));
      const [original, next] = clientMocks.createSessionFromClient.mock.calls.map(
        ([input]) => input,
      );
      expect(next).toMatchObject({
        factoryId: central.id,
        attachmentIds: ["central-image"],
        promptMd: "Preserve the draft and its image",
        title: null,
      });
      expect(next.requestId).not.toBe(original.requestId);
    },
  );

  it("keeps the selected target and draft when another factory’s options arrive late", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<typeof centralOptions>();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(({ factoryId }) =>
      factoryId === central.id ? pending.promise : Promise.resolve(benchOptions),
    );
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    render(renderScope({ kind: "factory", factory: central }));
    const picker = await screen.findByRole("combobox", { name: "Factory" });
    expect(picker).toHaveTextContent(central.name);
    await user.type(screen.getByLabelText("Prompt"), "Keep this draft");
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: bench.name }));
    expect(await screen.findByText(stage.name)).toBeVisible();
    await act(async () => pending.resolve(centralOptions));

    expect(picker).toHaveTextContent(bench.name);
    expect(screen.getByText("Repository").parentElement).toHaveTextContent(repo.fullName);
    expect(screen.queryByRole("button", linkLinearIssue)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start session" }));
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ factoryId: bench.id, promptMd: "Keep this draft" }),
    );
  });

  it("preselects the viewed factory, retains the draft, and submits new choices for explicit Default", async () => {
    const user = userEvent.setup();
    const file = new File(["proof"], "proof.png", { type: "image/png" });
    clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(({ factoryId }) =>
      Promise.resolve(factoryId === central.id ? centralOptions : benchOptions),
    );
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
      id: "draft-image",
      fileName: file.name,
      contentType: file.type,
      sizeBytes: file.size,
    });
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    render(renderScope({ kind: "factory", factory: bench }));

    const picker = await screen.findByRole("combobox", { name: "Factory" });
    expect(picker).toHaveTextContent(bench.name);
    expect(await screen.findByText(stage.name)).toBeVisible();
    expect(screen.queryByRole("button", linkLinearIssue)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Prompt"), "Review the illustration");
    await user.upload(screen.getByLabelText("Add images"), file);
    await screen.findByText(/Ready/);

    picker.focus();
    await user.keyboard("{Enter}{Escape}");
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(picker).toHaveFocus();
    await user.keyboard("{Enter}{ArrowDown}{Enter}");
    expect(picker).toHaveTextContent(central.name);
    expect(picker).toHaveFocus();
    expect(await screen.findByRole("button", linkLinearIssue)).toBeVisible();
    expect(screen.queryByText(stage.name)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Review the illustration");
    expect(screen.getByText(file.name)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Start session" }));

    expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenNthCalledWith(1, {
      factoryId: bench.id,
      workspaceId,
    });
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenNthCalledWith(2, {
      factoryId: central.id,
      workspaceId,
    });
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        factoryId: central.id,
        githubRepositoryId: "central-repo",
        selectedStageIds: ["central-stage"],
        attachmentIds: ["draft-image"],
        promptMd: "Review the illustration",
        title: null,
      }),
    );
    expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledOnce();
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it.each([{ kind: "factory", factory: bench }, { kind: "unavailable" }] as const)(
    "requires an explicit choice for an unavailable $kind scope even with one option",
    async (scope) => {
      const user = userEvent.setup();
      clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([central]);
      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(centralOptions);
      render(renderScope(scope));

      const picker = await screen.findByRole("combobox", { name: "Factory" });
      expect(picker).toHaveTextContent("Choose a factory");
      expect(picker).toHaveAccessibleDescription(/Choose another\./);
      expect(clientMocks.loadSessionRepositoryOptionsFromClient).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
      await user.click(picker);
      expect(screen.queryByRole("option", { name: bench.name })).not.toBeInTheDocument();
      await user.click(screen.getByRole("option", { name: central.name }));
      const fixedFactory = await screen.findByText(central.name);
      expect(fixedFactory).toBeVisible();
      await waitFor(() => expect(fixedFactory.closest("dl")).toHaveFocus());
      expect(screen.queryByRole("combobox", { name: "Factory" })).not.toBeInTheDocument();
      expect(await screen.findByRole("button", linkLinearIssue)).toBeVisible();
      expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledExactlyOnceWith({
        factoryId: central.id,
        workspaceId,
      });
    },
  );

  it("renders initial factories immediately and loads session options without waiting for the factory refresh", async () => {
    const pending = Promise.withResolvers<(typeof bench)[]>();
    clientMocks.loadSessionCreationFactoriesFromClient.mockReturnValue(pending.promise);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={{ kind: "factory", factory: bench }}
          initialFactories={[bench, central]}
          onClose={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const picker = screen.getByRole("combobox", { name: "Factory" });
    expect(picker).toHaveTextContent(bench.name);
    expect(screen.queryByText("Loading factories…")).not.toBeInTheDocument();
    expect(await screen.findByText(stage.name)).toBeVisible();
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledWith({
      factoryId: bench.id,
      workspaceId,
    });

    await act(async () => pending.resolve([bench, central]));
    expect(picker).toHaveTextContent(bench.name);
  });

  it("keeps optimistic factories when the background refresh fails", async () => {
    const user = userEvent.setup();
    clientMocks.loadSessionCreationFactoriesFromClient.mockRejectedValue(new Error("Network down"));
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={{ kind: "factory", factory: bench }}
          initialFactories={[bench]}
          onClose={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    expect(await screen.findByText(stage.name)).toBeVisible();
    expect(screen.queryByText("Couldn’t load factories.")).not.toBeInTheDocument();
    expect(screen.getByText("Factory").parentElement).toHaveTextContent(bench.name);
    await user.type(screen.getByLabelText("Prompt"), "Start anyway");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
      expect.objectContaining({ factoryId: bench.id, promptMd: "Start anyway" }),
    );
  });

  it("reconciles a background removal and preserves the prompt draft", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<(typeof central)[]>();
    clientMocks.loadSessionCreationFactoriesFromClient.mockReturnValue(pending.promise);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={{ kind: "factory", factory: bench }}
          initialFactories={[bench, central]}
          onClose={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    expect(await screen.findByText(stage.name)).toBeVisible();
    await user.type(screen.getByLabelText("Prompt"), "Keep this draft");

    await act(async () => pending.resolve([central]));

    expect(await screen.findByText(/Choose another\./)).toBeVisible();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Keep this draft");
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
  });

  it("ignores a late eligible catalog for a previous scope when the current one is empty", async () => {
    const pending = Promise.withResolvers<(typeof bench)[]>();
    clientMocks.loadSessionCreationFactoriesFromClient
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce([]);
    const view = render(renderScope({ kind: "factory", factory: bench }));
    expect(screen.getByText("Loading factories…")).toBeVisible();
    view.rerender(renderScope({ kind: "factory", factory: central }));
    expect(await screen.findByText(/can’t start a session in any active factory/)).toBeVisible();
    await act(async () => pending.resolve([bench, central]));
    expect(screen.queryByRole("combobox", { name: "Factory" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).not.toHaveBeenCalled();
  });

  it("clears publication and override choices before starting in a different factory", async () => {
    const user = userEvent.setup();
    const routing = routingOptions(1);
    const workflow = {
      workflowId: "00000000-0000-4000-8000-000000000015",
      activationId: "00000000-0000-4000-8000-000000000016",
      label: "Benchmark publication",
    };
    const fetchOptions = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ definitionDigest: digest, options: [workflow] }),
      );
    clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(({ factoryId }) =>
      Promise.resolve(
        factoryId === central.id ? centralOptions : { ...routing, factoryId: bench.id },
      ),
    );
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    try {
      render(renderScope({ kind: "factory", factory: bench }));
      const picker = await screen.findByRole("combobox", { name: "Factory" });
      const pick = async (trigger: HTMLElement, name: string | RegExp) => {
        await user.click(trigger);
        await user.click(screen.getByRole("option", { name }));
      };
      await pick(await screen.findByRole("combobox", { name: "Workflow" }), workflow.label);
      await pick(picker, central.name);
      expect(screen.queryByRole("combobox", { name: "Workflow" })).not.toBeInTheDocument();
      await pick(picker, bench.name);
      expect(await screen.findByRole("combobox", { name: "Workflow" })).toHaveTextContent(
        "Default pipeline",
      );
      await pick(screen.getByRole("combobox", { name: "Routing for this session" }), /Fallback/);
      await user.type(screen.getByRole("textbox", { name: "Reason for override" }), routingReason);
      await pick(picker, central.name);
      expect(
        screen.queryByRole("textbox", { name: "Reason for override" }),
      ).not.toBeInTheDocument();
      await user.type(screen.getByLabelText("Prompt"), "Start without stale options");
      await user.click(screen.getByRole("button", { name: "Start session" }));
      const [input] = clientMocks.createSessionFromClient.mock.calls[0];
      expect(input.factoryId).toBe(central.id);
      expect(input.workflowSelection).toBeUndefined();
      expect(input.routingOverride).toBeUndefined();
      expect(input.factoryDefinitionDigest).toBeUndefined();
    } finally {
      fetchOptions.mockRestore();
    }
  });

  it("does not retry an uncertain request or delete its uploaded image in another factory", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<unknown>();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(({ factoryId }) =>
      Promise.resolve(factoryId === central.id ? centralOptions : benchOptions),
    );
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
      id: "proof-attachment",
      fileName: "proof.png",
      contentType: "image/png",
      sizeBytes: 5,
    });
    clientMocks.createSessionFromClient.mockImplementationOnce(() => pending.promise);
    render(renderScope({ kind: "factory", factory: bench }));
    await user.upload(
      await screen.findByLabelText("Add images"),
      new File(["proof"], "proof.png", { type: "image/png" }),
    );
    await screen.findByText(/Ready/);
    await user.type(screen.getByLabelText("Prompt"), "Preserve this upload");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    const [original] = clientMocks.createSessionFromClient.mock.calls[0];

    const picker = screen.getByRole("combobox", { name: "Factory" });
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: central.name }));
    await act(async () => pending.reject(new TypeError("Failed to fetch")));
    expect(screen.getByText(/A session may already exist in Bench factory/)).toBeVisible();
    expect(screen.getByText(/Select that factory above to retry/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry original request" })).toBeDisabled();
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce();
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Preserve this upload");

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: bench.name }));
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    await user.click(screen.getByRole("button", { name: "Retry original request" }));
    expect(clientMocks.createSessionFromClient).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        ...original,
        attachmentIds: ["proof-attachment"],
        factoryId: bench.id,
      }),
    );
  });

  it("keeps a setup error scoped and never offers the default repositories", async () => {
    const error = Object.assign(
      new Error("Publish a factory definition before starting a session here."),
      {
        setupHref: `/w/acme/definition?factory=${bench.id}#factory-setup`,
      },
    );
    clientMocks.loadSessionRepositoryOptionsFromClient.mockRejectedValueOnce(error);
    render(renderScope({ kind: "factory", factory: bench }));
    expect(await screen.findByText(error.message)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open setup" })).toHaveAttribute(
      "href",
      error.setupHref,
    );
    expect(screen.queryByRole("combobox", { name: "Repository" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledExactlyOnceWith({
      factoryId: bench.id,
      workspaceId,
    });
  });

  it("never unlocks a factory-bound entry even when the viewer can start elsewhere", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    render(renderScope({ kind: "pinned", factory: bench }));
    expect(await screen.findByText(stage.name)).toBeVisible();
    expect(screen.getByText("Factory").parentElement).toHaveTextContent(bench.name);
    expect(screen.queryByRole("combobox", { name: "Factory" })).not.toBeInTheDocument();
    expect(clientMocks.loadSessionCreationFactoriesFromClient).not.toHaveBeenCalled();
    expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledExactlyOnceWith({
      factoryId: bench.id,
      workspaceId,
    });
  });

  it("keeps a pinned destination on its fixed factory when optimistic factories are supplied", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(benchOptions);
    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={{ kind: "pinned", factory: bench }}
          initialFactories={[bench, central]}
          onClose={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );
    expect(await screen.findByText(stage.name)).toBeVisible();
    expect(screen.getByText("Factory").parentElement).toHaveTextContent(bench.name);
    expect(screen.queryByRole("combobox", { name: "Factory" })).not.toBeInTheDocument();
    expect(clientMocks.loadSessionCreationFactoriesFromClient).not.toHaveBeenCalled();
  });

  it("keeps reloading reachable when an empty shell seed fails to refresh", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce([bench, central]);
    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={{ kind: "all" }}
          initialFactories={[]}
          onClose={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    expect(screen.queryByText("Loading factories…")).not.toBeInTheDocument();
    expect(await screen.findByText("Couldn’t load factories.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reload factories" }));

    expect(await screen.findByRole("combobox", { name: "Factory" })).toHaveTextContent(
      "Choose a factory",
    );
    expect(screen.queryByText("Couldn’t load factories.")).not.toBeInTheDocument();
  });
});

const pinnedScope = {
  kind: "pinned",
  factory: { id: "00000000-0000-4000-8000-000000000030", name: "Default Factory" },
} satisfies SessionCreationScope;
const scopedOptionFields = { factoryId: pinnedScope.factory.id, linearIssueLinking: true };

describe("CreateSessionDialog accessibility", () => {
  it.each([true, false])(
    "preserves compiled selections when the pinned repository is available %s",
    async (available) => {
      const user = userEvent.setup();
      const workspaceId = "00000000-0000-4000-8000-000000000001";
      const repositoryId = "00000000-0000-4000-8000-000000000022";
      const compileId = "00000000-0000-4000-8000-000000000012";
      const shipId = "00000000-0000-4000-8000-000000000011";
      const factoryDefinitionDigest = "d".repeat(64);
      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
        ...scopedOptionFields,
        canDraftSpecification: available,
        defaultGithubRepositoryId: repositoryId,
        factoryDefinitionDigest,
        pipelineId: "00000000-0000-4000-8000-000000000010",
        repositoryOptions: available ? [{ fullName: "acme/pinned", id: repositoryId }] : [],
        stageOptions: [
          { description: "Compiled first", id: compileId, name: "Compile", position: 1 },
          { description: "Compiled second", id: shipId, name: "Ship", position: 2 },
        ],
      });
      clientMocks.createSessionFromClient.mockResolvedValue({
        canonicalUrl: "/w/acme/sessions/42",
        number: 42,
      });

      render(
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open
            userId="user-1"
            workspaceId={workspaceId}
            workspaceSlug="acme"
          />
        </OverlayProvider>,
      );

      const stages = within(await screen.findByRole("list", { name: "Stages" }));
      expect(stages.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
        "1Compile",
        "2Ship",
      ]);
      expect(screen.queryByRole("button", { name: /^Stages/ })).not.toBeInTheDocument();
      await user.type(screen.getByLabelText("Prompt"), "Build this with the active factory");
      const start = screen.getByRole("button", { name: "Start session" });
      if (available) {
        expect(screen.getByText("Repository").parentElement).toHaveTextContent("acme/pinned");
        expect(screen.queryByRole("combobox", { name: "Repository" })).not.toBeInTheDocument();
        const specification = screen.getByRole("checkbox", {
          name: "Draft a specification in the first stage",
        });
        expect(specification).not.toBeChecked();
        expect(specification).toHaveAccessibleDescription(
          "Compile writes a specification without changing code and can ask you clarifying questions.",
        );
        await user.click(specification);
        expect(stages.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
          "1CompileSpec",
          "2Ship",
        ]);
        await user.click(start);
        expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
          expect.objectContaining({
            draftSpecification: true,
            factoryDefinitionDigest,
            githubRepositoryId: repositoryId,
            selectedStageIds: [compileId, shipId],
          }),
        );
      } else {
        expect(
          screen.queryByRole("checkbox", { name: "Draft a specification in the first stage" }),
        ).toBeNull();
        expect(
          screen.getByText("This factory needs a writable repository to start a session."),
        ).toBeVisible();
        expect(start).toBeDisabled();
        expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
      }
    },
  );

  it("adds a Plan auto-approval checkbox and submits it", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const repositoryId = "00000000-0000-4000-8000-000000000022";
    const planId = "00000000-0000-4000-8000-000000000012";
    const buildId = "00000000-0000-4000-8000-000000000011";
    const factoryDefinitionDigest = "d".repeat(64);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      canAutoApprovePlanStage: true,
      defaultGithubRepositoryId: repositoryId,
      factoryDefinitionDigest,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [{ fullName: "acme/pinned", id: repositoryId }],
      stageOptions: [
        { description: "Plan the work", id: planId, name: "Plan", position: 1, slug: "plan" },
        { description: "Build it", id: buildId, name: "Build", position: 2, slug: "build" },
      ],
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    await user.type(screen.getByLabelText("Prompt"), "Build this with the active factory");
    const autoApprove = await screen.findByRole("checkbox", {
      name: "Auto-approve Plan stage",
    });
    expect(autoApprove).not.toBeChecked();
    expect(autoApprove).toHaveAccessibleDescription(
      "Plan is approved automatically when it finishes.",
    );

    await user.click(autoApprove);
    const stages = within(screen.getByRole("list", { name: "Stages" }));
    expect(stages.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "1PlanAuto-approve",
      "2Build",
    ]);

    await user.click(screen.getByRole("button", { name: "Start session" }));
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
      expect.objectContaining({ autoApprovePlanStage: true }),
    );
  });

  it.each([true, false])(
    "submits a chosen writable repository when the configured default is available %s",
    async (defaultAvailable) => {
      const user = userEvent.setup();
      const defaultId = "00000000-0000-4000-8000-000000000022";
      const alternateId = "00000000-0000-4000-8000-000000000023";
      const factoryDefinitionDigest = "d".repeat(64);
      const stageId = "00000000-0000-4000-8000-000000000012";
      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
        ...scopedOptionFields,
        defaultGithubRepositoryId: defaultId,
        factoryDefinitionDigest,
        pipelineId: "00000000-0000-4000-8000-000000000010",
        repositoryOptions: [
          ...(defaultAvailable ? [{ fullName: "acme/default", id: defaultId }] : []),
          { fullName: "acme/alternate", id: alternateId },
        ],
        stageOptions: [{ id: stageId, name: "Build", position: 1 }],
      });
      clientMocks.createSessionFromClient.mockResolvedValue({
        canonicalUrl: "/w/acme/sessions/42",
        number: 42,
      });

      render(
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open
            userId="user-1"
            workspaceId="00000000-0000-4000-8000-000000000001"
            workspaceSlug="acme"
          />
        </OverlayProvider>,
      );

      const repository = await screen.findByRole("combobox", { name: "Repository" });
      await user.type(screen.getByLabelText("Prompt"), "Build with a writable binding");
      const start = screen.getByRole("button", { name: "Start session" });
      if (defaultAvailable) {
        expect(repository).toHaveTextContent("acme/default");
        expect(start).toBeEnabled();
      } else {
        expect(repository).toHaveTextContent("Choose a repository");
        expect(start).toBeDisabled();
      }

      await user.click(repository);
      await user.click(screen.getByRole("option", { name: "acme/alternate" }));
      await user.click(start);

      expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
        expect.objectContaining({
          factoryDefinitionDigest,
          githubRepositoryId: alternateId,
          selectedStageIds: [stageId],
        }),
      );
    },
  );

  it("announces the lazy loading state inside the shared modal", async () => {
    render(
      <OverlayProvider>
        <CreateSessionDialogLoading />
      </OverlayProvider>,
    );

    expect(await screen.findByRole("dialog", { name: /^New session$/ })).toBeVisible();
    const loadingStatus = screen.getByText("Loading session form…").closest('[role="status"]');
    expect(loadingStatus).toHaveAttribute("aria-busy", "true");
    expect(loadingStatus).toHaveTextContent("Loading session form…");
  });

  it("dismisses the lazy loading state with Escape and closes the parent flow", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <OverlayProvider>
        <CreateSessionDialogLoading onClose={onClose} />
      </OverlayProvider>,
    );

    expect(await screen.findByRole("dialog", { name: /^New session$/ })).toBeVisible();

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("names the default factory in a visible, labeled field", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId="00000000-0000-4000-8000-000000000001"
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "New session" });
    expect(within(dialog).getByText("Factory").parentElement).toHaveTextContent("Default Factory");
  });

  it("labels, focuses, traps, locks, and keyboard-dismisses the shared Dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });

    render(
      <OverlayProvider>
        <button type="button">Outside</button>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={onClose}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId="00000000-0000-4000-8000-000000000001"
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "New session" });
    expect(dialog).toHaveAccessibleName("New session");
    expect(dialog).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText("Work to start")).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("Prompt")).toHaveFocus());
    await waitFor(() => expect(document.body.dataset.scrollLocked).toBe("1"));
    expect(screen.getByText("Outside").closest("button")).toHaveAttribute("aria-hidden", "true");

    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("starts a session from a Linear issue without requiring a prompt", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const userId = "00000000-0000-4000-8000-000000000002";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={onClose}
          open
          userId={userId}
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    await user.type(await openLinearField(user), "https://linear.app/acme/issue/TEAM-42/title");
    expect(screen.queryByRole("button", linkLinearIssue)).not.toBeInTheDocument();
    expect(screen.getByText("Wallie will use the issue description.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Start session" }));

    await waitFor(() =>
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith({
        attachmentIds: [],
        factoryId: pinnedScope.factory.id,
        requestId: expect.any(String),
        githubRepositoryId: null,
        linearIssueUrl: "https://linear.app/acme/issue/TEAM-42/title",
        promptMd: "",
        selectedStageIds: ["00000000-0000-4000-8000-000000000011"],
        title: null,
        workspaceId,
      }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(router.push).toHaveBeenCalledWith("/w/acme/sessions/42");
  });

  it("uploads selected images and submits their ids in display order", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValue({
      contentType: "image/png",
      fileName: "design.png",
      id: "00000000-0000-4000-8000-000000000020",
      sizeBytes: 8,
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    await user.type(await screen.findByLabelText("Prompt"), "Implement the attached design");
    const image = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "design.png",
      { type: "image/png" },
    );
    await user.upload(screen.getByLabelText("Add images"), image);
    await screen.findByText(/8 B · Ready/);
    await user.click(screen.getByRole("button", { name: "Start session" }));

    await waitFor(() =>
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
        expect.objectContaining({
          attachmentIds: ["00000000-0000-4000-8000-000000000020"],
          promptMd: "Implement the attached design",
        }),
      ),
    );
  });

  it("accepts prompt images from clipboard paste and drop on the prompt box", async () => {
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    clientMocks.uploadSessionAttachmentFromClient
      .mockResolvedValueOnce({
        contentType: "image/png",
        fileName: "pasted.png",
        id: "00000000-0000-4000-8000-000000000020",
        sizeBytes: 8,
      })
      .mockResolvedValueOnce({
        contentType: "image/png",
        fileName: "dropped.png",
        id: "00000000-0000-4000-8000-000000000021",
        sizeBytes: 8,
      });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pasted = new File([bytes], "pasted.png", { type: "image/png" });
    const dropped = new File([bytes], "dropped.png", { type: "image/png" });
    const prompt = await screen.findByLabelText("Prompt");
    const composer = prompt.closest(".ui-composer") as HTMLElement;
    fireEvent.paste(prompt, {
      clipboardData: {
        items: [
          {
            getAsFile: () => pasted,
            kind: "file",
            type: "image/png",
          },
        ],
      },
    });

    fireEvent.dragEnter(composer, { dataTransfer: { files: [], types: ["Files"] } });
    fireEvent.dragOver(composer, { dataTransfer: { files: [], types: ["Files"] } });
    expect(composer).toHaveAttribute("data-drag-active", "true");
    expect(screen.getByText("Drop images to attach")).toBeInTheDocument();

    fireEvent.drop(prompt, { dataTransfer: { files: [dropped], types: ["Files"] } });
    expect(composer).not.toHaveAttribute("data-drag-active");
    expect(screen.queryByText("Drop images to attach")).not.toBeInTheDocument();

    await waitFor(() =>
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(2),
    );
    expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenNthCalledWith(1, {
      file: pasted,
      workspaceId,
    });
    expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenNthCalledWith(2, {
      file: dropped,
      workspaceId,
    });
  });

  it("uploads images dropped on the attachments strip exactly once", async () => {
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
      contentType: "image/png",
      fileName: "dropped.png",
      id: "00000000-0000-4000-8000-000000000021",
      sizeBytes: 8,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const dropped = new File([bytes], "dropped.png", { type: "image/png" });
    await screen.findByLabelText("Prompt");
    fireEvent.drop(screen.getByRole("group", { name: "Attachments" }), {
      dataTransfer: { files: [dropped], types: ["Files"] },
    });

    await waitFor(() =>
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(1),
    );
    expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledWith({
      file: dropped,
      workspaceId,
    });
  });

  it("keeps native text drag-and-drop inside the prompt", async () => {
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const prompt = await screen.findByLabelText("Prompt");
    const composer = prompt.closest(".ui-composer") as HTMLElement;
    const textDrag = { dataTransfer: { files: [], types: ["text/plain"] } };

    expect(fireEvent.dragOver(prompt, textDrag)).toBe(true);
    expect(fireEvent.drop(prompt, textDrag)).toBe(true);
    expect(composer).not.toHaveAttribute("data-drag-active");
    expect(screen.queryByText("Drop images to attach")).not.toBeInTheDocument();
    expect(clientMocks.uploadSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it("rejects invalid and oversized images dropped on the prompt box", async () => {
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const prompt = await screen.findByLabelText("Prompt");
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const invalid = new File([bytes], "notes.txt", { type: "text/plain" });
    const oversized = new File([bytes], "huge.png", { type: "image/png" });
    Object.defineProperty(oversized, "size", { value: 4 * 1024 * 1024 + 1 });

    fireEvent.drop(prompt, { dataTransfer: { files: [invalid, oversized], types: ["Files"] } });

    expect(await screen.findByText("Use PNG, JPEG, or WebP images up to 4 MB each.")).toBeVisible();
    expect(clientMocks.uploadSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it("does not start a sixth upload or highlight once the image limit is reached", async () => {
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    for (let index = 0; index < 5; index += 1) {
      clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
        contentType: "image/png",
        fileName: `image-${index}.png`,
        id: `00000000-0000-4000-8000-00000000003${index}`,
        sizeBytes: 8,
      });
    }

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const prompt = await screen.findByLabelText("Prompt");
    const composer = prompt.closest(".ui-composer") as HTMLElement;
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const files = Array.from(
      { length: 5 },
      (_, index) => new File([bytes], `image-${index}.png`, { type: "image/png" }),
    );
    fireEvent.drop(prompt, { dataTransfer: { files, types: ["Files"] } });
    await waitFor(() =>
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(5),
    );
    expect(await screen.findByText("5-image limit reached")).toBeVisible();

    fireEvent.dragEnter(composer, { dataTransfer: { files: [], types: ["Files"] } });
    expect(composer).not.toHaveAttribute("data-drag-active");

    const sixth = new File([bytes], "sixth.png", { type: "image/png" });
    fireEvent.drop(prompt, { dataTransfer: { files: [sixth], types: ["Files"] } });
    expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(5);
  });

  it("blocks new image drops while a session submission is in flight", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    clientMocks.createSessionFromClient.mockReturnValue(new Promise(() => undefined));

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const prompt = await screen.findByLabelText("Prompt");
    const composer = prompt.closest(".ui-composer") as HTMLElement;
    await user.type(prompt, "Submit this session");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(prompt).toBeDisabled());

    fireEvent.dragEnter(composer, { dataTransfer: { files: [], types: ["Files"] } });
    expect(composer).not.toHaveAttribute("data-drag-active");
    const dropped = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "dropped.png",
      { type: "image/png" },
    );
    expect(fireEvent.drop(prompt, { dataTransfer: { files: [dropped], types: ["Files"] } })).toBe(
      false,
    );
    expect(clientMocks.uploadSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it("clears a Linear URL error when the URL is corrected", async () => {
    const user = userEvent.setup();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId="00000000-0000-4000-8000-000000000001"
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const linearInput = await openLinearField(user);
    await user.type(linearInput, "https://linear.app/acme/settings");
    await user.tab();
    expect(screen.getByText("Paste a Linear issue link.")).toBeVisible();

    await user.clear(linearInput);
    await user.type(linearInput, "https://linear.app/acme/issue/TEAM-42/title");

    expect(screen.queryByText("Paste a Linear issue link.")).toBeNull();
  });

  it("removes a linked Linear issue and returns to the composer action", async () => {
    const user = userEvent.setup();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId="00000000-0000-4000-8000-000000000001"
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const linearInput = await openLinearField(user);
    await user.type(linearInput, "https://linear.app/acme/settings");
    await user.tab();
    expect(screen.getByText("Paste a Linear issue link.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Remove Linear issue" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.queryByLabelText("Linear issue URL")).not.toBeInTheDocument();
    expect(screen.queryByText("Paste a Linear issue link.")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", linkLinearIssue)).toHaveFocus());

    await user.type(screen.getByLabelText("Prompt"), "Build without the issue");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() =>
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
        expect.objectContaining({ linearIssueUrl: null, promptMd: "Build without the issue" }),
      ),
    );
  });

  it("defaults every stage on, validates an empty selection, and submits a partial selection", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const planStageId = "00000000-0000-4000-8000-000000000011";
    const buildStageId = "00000000-0000-4000-8000-000000000012";
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: null,
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [],
      stageOptions: [
        { description: "Plan the work", id: planStageId, name: "Plan", position: 1 },
        { description: "Build the work", id: buildStageId, name: "Build", position: 2 },
      ],
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const stagesButton = await screen.findByRole("button", { name: "Stages All 2 stages" });
    stagesButton.focus();
    await user.keyboard(" ");
    expect(stagesButton).toHaveAttribute("aria-expanded", "true");
    const planCheckbox = screen.getByRole("checkbox", { name: "Plan (Plan the work)" });
    const buildCheckbox = screen.getByRole("checkbox", { name: "Build (Build the work)" });
    expect(planCheckbox).toBeChecked();
    expect(buildCheckbox).toBeChecked();

    await user.click(buildCheckbox);
    expect(screen.getByRole("button", { name: "Stages 1 of 2 stages" })).toBeVisible();
    await user.click(planCheckbox);
    expect(screen.getByText("Select at least one stage.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();

    await user.click(planCheckbox);
    await user.type(screen.getByLabelText("Prompt"), "Build the dashboard");
    expect(screen.queryByLabelText(/Title/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start session" }));

    await waitFor(() =>
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
        expect.objectContaining({
          promptMd: "Build the dashboard",
          selectedStageIds: [planStageId],
          title: null,
          workspaceId,
        }),
      ),
    );
  });

  it("refreshes session options after a selected-stage conflict", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const pipelineId = "00000000-0000-4000-8000-000000000010";
    const planStageId = "00000000-0000-4000-8000-000000000011";
    const buildStageId = "00000000-0000-4000-8000-000000000012";
    clientMocks.loadSessionRepositoryOptionsFromClient
      .mockResolvedValueOnce({
        ...scopedOptionFields,
        defaultGithubRepositoryId: null,
        pipelineId,
        repositoryOptions: [],
        stageOptions: [
          { description: "Plan the work", id: planStageId, name: "Plan", position: 1 },
        ],
      })
      .mockResolvedValueOnce({
        ...scopedOptionFields,
        defaultGithubRepositoryId: null,
        pipelineId,
        repositoryOptions: [],
        stageOptions: [
          { description: "Plan the work", id: planStageId, name: "Plan", position: 1 },
          { description: "Build the work", id: buildStageId, name: "Build", position: 2 },
        ],
      });
    clientMocks.createSessionFromClient.mockRejectedValueOnce(
      Object.assign(
        new Error("The workspace pipeline changed. Refresh the stage options and try again."),
        { code: "session_options_changed" },
      ),
    );

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId="00000000-0000-4000-8000-000000000002"
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    expect(await screen.findByRole("button", { name: "Stages 1 stage selected" })).toBeVisible();
    await user.type(screen.getByLabelText("Prompt"), "Build the dashboard");
    await user.click(screen.getByRole("button", { name: "Start session" }));

    expect(
      await screen.findByText(
        "Session options changed. Review the refreshed options, then start again.",
      ),
    ).toBeVisible();
    await waitFor(() =>
      expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByRole("button", { name: "Stages All 2 stages" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Start session" })).toBeEnabled();
  });

  it.each([
    { modifier: "Meta", name: "Command" },
    { modifier: "Control", name: "Control" },
  ])(
    "starts a valid session with $name+Enter and leaves bare Enter to the prompt",
    async ({ modifier }) => {
      const user = userEvent.setup();
      const workspaceId = "00000000-0000-4000-8000-000000000001";
      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
        ...scopedOptionFields,
        defaultGithubRepositoryId: null,
        pipelineId: "00000000-0000-4000-8000-000000000010",
        repositoryOptions: [],
        stageOptions: [
          {
            description: "Plan the work",
            id: "00000000-0000-4000-8000-000000000011",
            name: "Plan",
            position: 1,
          },
        ],
      });
      clientMocks.createSessionFromClient.mockResolvedValue({
        canonicalUrl: "/w/acme/sessions/42",
        number: 42,
      });

      render(
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open
            userId="00000000-0000-4000-8000-000000000002"
            workspaceId={workspaceId}
            workspaceSlug="acme"
          />
        </OverlayProvider>,
      );

      const prompt = await screen.findByLabelText("Prompt");
      await user.type(prompt, "Build the dashboard{Enter}with keyboard support");
      expect(prompt).toHaveValue("Build the dashboard\nwith keyboard support");
      expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
      const start = screen.getByRole("button", { name: "Start session" });
      expect(start).toHaveAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter");
      // The printed hint is decorative: the shortcut is exposed through ARIA.
      expect(within(start).getByText("Ctrl ↵")).toHaveAttribute("aria-hidden", "true");

      await user.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

      await waitFor(() =>
        expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
          expect.objectContaining({
            promptMd: "Build the dashboard\nwith keyboard support",
            workspaceId,
          }),
        ),
      );
    },
  );

  it("closes only an open repository select on Escape, not the New session sheet", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(
      draftOptionsWithRepositoryChoice(),
    );
    const user = userEvent.setup();
    render(<DraftHarness />);

    const repository = await screen.findByRole("combobox", { name: "Repository" });
    await user.click(repository);
    expect(await screen.findByRole("listbox")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "New session" })).toBeVisible();
    expect(repository).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "New session" })).not.toBeInTheDocument();
  });

  it("tabs through the expanded form and footer actions in both directions without leaving the dialog", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(
      draftOptionsWithRepositoryChoice(),
    );
    const user = userEvent.setup();
    render(<DraftHarness />);

    const prompt = await screen.findByLabelText("Prompt");
    await user.type(prompt, "Build the dashboard");
    const stages = await screen.findByRole("button", { name: "Stages 1 stage selected" });
    const formFields = [
      screen.getByLabelText("Add images"),
      screen.getByRole("button", linkLinearIssue),
      // The Options toggle is `sm:hidden`; jsdom applies no media queries, so it is focusable here.
      screen.getByRole("button", { name: /^Options/ }),
      screen.getByRole("combobox", { name: "Repository" }),
      stages,
    ];
    for (const field of formFields) {
      await user.tab();
      expect(field).toHaveFocus();
    }

    await user.keyboard("{Enter}");
    expect(stages).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog", { name: "New session" });
    const remainingControls = [
      screen.getByRole("checkbox", { name: "Plan (Plan the work)" }),
      screen.getByRole("button", { name: "Discard draft" }),
      screen.getByRole("button", { name: "Close" }),
      screen.getByRole("button", { name: "Start session" }),
      screen.getByRole("button", { name: "Close dialog" }),
      prompt,
    ];
    for (const control of remainingControls) {
      await user.tab();
      expect(control).toHaveFocus();
      expect(dialog).toContainElement(control);
    }
    for (const control of [...remainingControls.slice(0, -1)].reverse()) {
      await user.tab({ shift: true });
      expect(control).toHaveFocus();
    }
    await user.tab({ shift: true });
    expect(stages).toHaveFocus();
    expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
  });

  it.each([
    { name: "clipped", bodyHeight: 400, scrollTop: 213 },
    { name: "taller than the available body", bodyHeight: 80, scrollTop: 0 },
  ])("reveals the $name prompt when focus wraps without scrolling the dialog", async (viewport) => {
    prepareDraftOptions();
    const user = userEvent.setup();
    render(<DraftHarness />);

    const prompt = await screen.findByLabelText("Prompt");
    const dialog = screen.getByRole("dialog", { name: "New session" });
    const body = prompt.closest("form")?.firstElementChild;
    if (!(body instanceof HTMLElement)) throw new Error("Session form body is missing.");

    body.scrollTop = viewport.scrollTop;
    const bodyRect = vi
      .spyOn(body, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 135, 400, viewport.bodyHeight));
    const promptRect = vi
      .spyOn(prompt, "getBoundingClientRect")
      .mockImplementation(() => new DOMRect(0, 176 - body.scrollTop, 400, 128));
    try {
      act(() => screen.getByRole("button", { name: "Close dialog" }).focus());
      await user.tab();

      expect(prompt).toHaveFocus();
      expect(body.scrollTop).toBe(41);
      expect(prompt.getBoundingClientRect().top).toBe(body.getBoundingClientRect().top);
      expect(dialog.scrollTop).toBe(0);
    } finally {
      bodyRect.mockRestore();
      promptRect.mockRestore();
    }
  });

  it("keeps the form scroll position when keyboard focus moves through portaled repository options", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...scopedOptionFields,
      defaultGithubRepositoryId: "repo-1",
      pipelineId: "pipeline-1",
      repositoryOptions: [
        { id: "repo-1", fullName: "acme/app" },
        { id: "repo-2", fullName: "acme/service" },
      ],
      stageOptions: [{ id: "stage-1", name: "Plan", position: 1, description: "Plan the work" }],
    });
    const user = userEvent.setup();
    render(<DraftHarness />);

    const repository = await screen.findByRole("combobox", { name: "Repository" });
    await user.click(repository);
    const option = await screen.findByRole("option", { name: "acme/service" });
    const body = repository.closest("form")?.firstElementChild;
    if (!(body instanceof HTMLElement)) throw new Error("Session form body is missing.");
    expect(body).not.toContainElement(option);

    body.scrollTop = 200;
    const bodyRect = vi
      .spyOn(body, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 100, 400, 200));
    const optionRect = vi
      .spyOn(option, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 500, 400, 24));
    try {
      await user.keyboard("{ArrowDown}");

      expect(option).toHaveFocus();
      expect(body.scrollTop).toBe(200);
    } finally {
      bodyRect.mockRestore();
      optionRect.mockRestore();
    }
  });

  it.each([
    { name: "below", bodyHeight: 300, triggerTop: 170, availableHeight: 226 },
    { name: "above", bodyHeight: 300, triggerTop: 370, availableHeight: 206 },
    {
      name: "over the trigger in a tiny body",
      bodyHeight: 100,
      triggerTop: 180,
      availableHeight: 84,
    },
    {
      name: "inside the body when its focused trigger moves below it",
      bodyHeight: 100,
      triggerTop: 312.5,
      availableHeight: 84,
    },
  ])("keeps repository options $name clear of the dialog footer", async (viewport) => {
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(
      draftOptionsWithRepositoryChoice(),
    );
    const user = userEvent.setup();
    render(<DraftHarness />);

    const repository = await screen.findByRole("combobox", { name: "Repository" });
    const dialog = screen.getByRole("dialog", { name: "New session" });
    const body = repository.closest("form")?.firstElementChild;
    if (!(body instanceof HTMLElement)) throw new Error("Session form body is missing.");
    dialog.style.transform = "translateX(-50%)";
    const dialogRect = vi
      .spyOn(dialog, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 50, 400, 500));
    const bodyRect = vi
      .spyOn(body, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 150, 400, viewport.bodyHeight));
    const triggerRect = vi
      .spyOn(repository, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, viewport.triggerTop, 400, 40));
    try {
      await user.click(repository);

      const listbox = await screen.findByRole("listbox", { name: "Repository" });
      expect(screen.getByRole("option", { name: "acme/app" })).toHaveFocus();
      const availableHeight = Number.parseFloat(
        listbox.style.getPropertyValue("--radix-select-content-available-height"),
      );
      expect(availableHeight).toBe(viewport.availableHeight);
      const popupTop = listbox.style.top
        ? Number.parseFloat(listbox.style.top) + 50
        : 550 - Number.parseFloat(listbox.style.bottom) - availableHeight;
      expect(popupTop).toBeGreaterThanOrEqual(150);
      expect(popupTop + availableHeight).toBeLessThanOrEqual(150 + viewport.bodyHeight);
    } finally {
      dialogRect.mockRestore();
      bodyRect.mockRestore();
      triggerRect.mockRestore();
    }
  });

  it("keeps a checked specification draft when refreshed options lose the named agent", async () => {
    const user = userEvent.setup();
    const key = { factoryId: pinnedScope.factory.id, userId: "user-1", workspaceId: "workspace-1" };
    const options = {
      ...scopedOptionFields,
      defaultGithubRepositoryId: "repo-1",
      factoryDefinitionDigest: "a".repeat(64),
      pipelineId: "pipeline-1",
      repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
      stageOptions: [{ description: "Scope work", id: "stage-1", name: "Scope", position: 1 }],
    };
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...options,
      canDraftSpecification: true,
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId={key.userId}
          workspaceId={key.workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    const checkbox = await screen.findByRole("checkbox", {
      name: "Draft a specification in the first stage",
    });
    await user.click(checkbox);
    await user.type(screen.getByLabelText("Prompt"), "Scope the work");
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...options,
      canDraftSpecification: false,
    });
    await act(async () => {
      invalidateSessionRepositoryCache(key.workspaceId);
      await loadSessionRepositories(key);
    });

    expect(checkbox).toBeChecked();
    expect(checkbox).toBeEnabled();
    expect(checkbox).toHaveAccessibleDescription(/No eligible agent/);
    const start = screen.getByRole("button", { name: "Start session" });
    expect(start).toBeDisabled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();

    await user.click(checkbox);
    await user.click(start);
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce();
    expect(clientMocks.createSessionFromClient.mock.calls[0][0]).not.toHaveProperty(
      "draftSpecification",
    );
  });

  it("waits for current published workflows after reopening the same factory", async () => {
    const user = userEvent.setup();
    const opts = draftOptions();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...opts,
      factoryDefinitionDigest: "d".repeat(64),
    });
    const workflow = {
      workflowId: "00000000-0000-4000-8000-000000000011",
      activationId: "00000000-0000-4000-8000-000000000012",
      label: "Previous publication",
    };
    const nextWorkflow = {
      ...workflow,
      activationId: "00000000-0000-4000-8000-000000000013",
      label: "Current publication",
    };
    const pending = Promise.withResolvers<Response>();
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ definitionDigest: "d".repeat(64), options: [workflow] }),
      )
      .mockReturnValueOnce(pending.promise);
    function dialog(open: boolean) {
      return (
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open={open}
            userId="user-1"
            workspaceId="workspace-1"
            workspaceSlug="acme"
          />
        </OverlayProvider>
      );
    }

    try {
      const view = render(dialog(true));
      const selector = await screen.findByRole("combobox", { name: "Workflow" });
      await user.click(selector);
      expect(await screen.findByRole("option", { name: workflow.label })).toBeVisible();
      await user.keyboard("{Escape}");

      view.rerender(dialog(false));
      view.rerender(dialog(true));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("combobox", { name: "Workflow" })).not.toBeInTheDocument();
      await act(async () =>
        pending.resolve(
          Response.json({ definitionDigest: "d".repeat(64), options: [nextWorkflow] }),
        ),
      );
      await user.click(await screen.findByRole("combobox", { name: "Workflow" }));
      expect(await screen.findByRole("option", { name: nextWorkflow.label })).toBeVisible();
      expect(screen.queryByRole("option", { name: workflow.label })).toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  it.each(["current", "superseded", "invalid"] as const)(
    "confirms only the requested activation when the launch link is %s",
    async (state) => {
      const user = userEvent.setup();
      const digest = "d".repeat(64);
      const published = {
        workflowId: "00000000-0000-4000-8000-000000000011",
        activationId: "00000000-0000-4000-8000-000000000012",
        label: "Release workflow",
      };
      const requested =
        state === "invalid"
          ? null
          : state === "superseded"
            ? "00000000-0000-4000-8000-000000000013"
            : published.activationId;
      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
        ...draftOptions(),
        factoryDefinitionDigest: digest,
      });
      clientMocks.createSessionFromClient.mockResolvedValue({
        canonicalUrl: "/w/acme/sessions/42",
        number: 42,
      });
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          Response.json({ definitionDigest: digest, options: [published] }),
        );
      try {
        render(
          <OverlayProvider>
            <CreateSessionDialog
              creationScope={pinnedScope}
              onClose={vi.fn()}
              open
              userId="user-1"
              workspaceId="workspace-1"
              workspaceSlug="acme"
              workflowLaunchActivationId={requested}
            />
          </OverlayProvider>,
        );
        await user.type(screen.getByLabelText("Prompt"), "Use the named publication");
        expect(screen.getByText("Factory").parentElement).toHaveTextContent(
          pinnedScope.factory.name,
        );
        expect(screen.queryByRole("combobox", { name: "Workflow" })).not.toBeInTheDocument();
        const start = screen.getByRole("button", { name: "Start session" });
        if (state === "current") {
          const target = await screen.findByText(published.label);
          expect(target).toBeVisible();
          expect(
            target.compareDocumentPosition(screen.getByLabelText("Prompt")) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          ).toBeTruthy();
          expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
          await user.click(start);
          expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
            expect.objectContaining({
              workflowSelection: { workflowId: published.workflowId, activationId: requested },
            }),
          );
        } else {
          const reason =
            state === "invalid"
              ? /workflow link is invalid/
              : /published workflow is no longer available/;
          const blocker = await screen.findByText(reason);
          expect(blocker).toBeVisible();
          expect(
            blocker.compareDocumentPosition(screen.getByLabelText("Prompt")) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          ).toBeTruthy();
          expect(start).toBeDisabled();
          const form = start.closest("form");
          expect(form).not.toBeNull();
          fireEvent.submit(form!);
          expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
        }
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it("shows and replays the submitted workflow after the link and publication are gone", async () => {
    const user = userEvent.setup();
    const definitionDigest = "d".repeat(64);
    const linked = {
      workflowId: "00000000-0000-4000-8000-000000000011",
      activationId: "00000000-0000-4000-8000-000000000012",
      label: "Linked publication",
    };
    const manual = {
      workflowId: "00000000-0000-4000-8000-000000000021",
      activationId: "00000000-0000-4000-8000-000000000022",
      label: "Manual publication",
    };
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...draftOptions(),
      factoryDefinitionDigest: definitionDigest,
    });
    clientMocks.createSessionFromClient
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ canonicalUrl: "/w/acme/sessions/42", number: 42 });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ definitionDigest, options: [manual] }));
    fetch.mockImplementationOnce(async () =>
      Response.json({ definitionDigest, options: [linked, manual] }),
    );
    const onClose = vi.fn();
    const dialog = (open: boolean, workflowLaunchActivationId?: string) => (
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={onClose}
          open={open}
          userId="user-1"
          workspaceId="workspace-1"
          workspaceSlug="acme"
          workflowLaunchActivationId={workflowLaunchActivationId}
        />
      </OverlayProvider>
    );
    try {
      const { rerender } = render(dialog(true));
      const workflow = await screen.findByRole("combobox", { name: "Workflow" });
      await user.click(workflow);
      await user.click(await screen.findByRole("option", { name: manual.label }));
      expect(workflow).toHaveTextContent(manual.label);
      await user.type(screen.getByLabelText("Prompt"), "Use the linked publication");

      rerender(dialog(true, linked.activationId));
      expect(screen.getByText(linked.label)).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Start session" }));
      await screen.findByText(/A session may already exist/);
      const [original] = clientMocks.createSessionFromClient.mock.calls[0]!;
      expect(original.workflowSelection).toEqual({
        workflowId: linked.workflowId,
        activationId: linked.activationId,
      });

      rerender(dialog(true, manual.activationId));
      const blockedRetry = screen.getByRole("button", { name: "Retry original request" });
      expect(blockedRetry).toBeDisabled();
      expect(
        screen.getByText(/An earlier request may already have created a session/),
      ).toBeVisible();
      expect(screen.getByText(manual.label)).toBeVisible();
      expect(screen.queryByText(linked.label)).not.toBeInTheDocument();
      fireEvent.submit(blockedRetry.closest("form")!);
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce();

      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(onClose).toHaveBeenCalledOnce();
      rerender(dialog(false));
      await act(async () => rerender(dialog(true)));
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(screen.getByText(linked.label)).toBeVisible();
      expect(screen.queryByText(manual.label)).not.toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "Workflow" })).not.toBeInTheDocument();
      expect(screen.queryByText(/Choose a current workflow/)).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Retry original request" }));
      expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2);
      expect(clientMocks.createSessionFromClient).toHaveBeenNthCalledWith(2, original);
    } finally {
      fetch.mockRestore();
    }
  });

  it("offers a published workflow only on its factory’s default repository", async () => {
    const user = userEvent.setup();
    const definitionDigest = "d".repeat(64);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...draftOptions(),
      factoryDefinitionDigest: definitionDigest,
      repositoryOptions: [
        { id: "repo-1", fullName: "acme/app" },
        { id: "repo-2", fullName: "acme/other" },
      ],
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    const published = {
      workflowId: "00000000-0000-4000-8000-000000000011",
      activationId: "00000000-0000-4000-8000-000000000012",
      label: "Published workflow",
    };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ definitionDigest, options: [published] }));
    try {
      render(
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open
            userId="user-1"
            workspaceId="workspace-1"
            workspaceSlug="acme"
          />
        </OverlayProvider>,
      );
      await user.type(screen.getByLabelText("Prompt"), "Build with the selected source");
      const workflow = await screen.findByRole("combobox", { name: "Workflow" });
      const repository = screen.getByRole("combobox", { name: "Repository" });
      await user.click(repository);
      await user.click(await screen.findByRole("option", { name: "acme/other" }));
      expect(workflow).toBeDisabled();

      await user.click(repository);
      await user.click(await screen.findByRole("option", { name: "acme/app" }));
      await user.click(workflow);
      await user.click(await screen.findByRole("option", { name: published.label }));
      await user.click(repository);
      await user.click(await screen.findByRole("option", { name: "acme/other" }));
      expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
      await user.click(workflow);
      expect(screen.queryByRole("option", { name: published.label })).toBeNull();
      await user.click(await screen.findByRole("option", { name: "Default pipeline" }));
      await user.click(screen.getByRole("button", { name: "Start session" }));
      await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce());
      const [request] = clientMocks.createSessionFromClient.mock.calls[0];
      expect(request).toMatchObject({ githubRepositoryId: "repo-2" });
      expect(request).not.toHaveProperty("workflowSelection");
    } finally {
      fetch.mockRestore();
    }
  });

  it.each([false, true])(
    "keeps the Workflow field and its choice while the session options are stale (a workflow is chosen: %s)",
    async (chosen) => {
      const user = userEvent.setup();
      const options = { ...draftOptions(), factoryDefinitionDigest: "d".repeat(64) };
      clientMocks.loadSessionRepositoryOptionsFromClient
        .mockResolvedValueOnce(options)
        .mockRejectedValueOnce(new Error("Session options are unavailable."))
        .mockResolvedValue(options);
      const published = {
        workflowId: "00000000-0000-4000-8000-000000000011",
        activationId: "00000000-0000-4000-8000-000000000012",
        label: "Published workflow",
      };
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({
          definitionDigest: options.factoryDefinitionDigest,
          options: [published],
        }),
      );
      try {
        render(
          <OverlayProvider>
            <CreateSessionDialog
              creationScope={pinnedScope}
              onClose={vi.fn()}
              open
              userId="user-1"
              workspaceId="workspace-1"
              workspaceSlug="acme"
            />
          </OverlayProvider>,
        );
        await user.type(screen.getByLabelText("Prompt"), "Build it");
        const field = await screen.findByRole("combobox", { name: "Workflow" });
        if (chosen) {
          await user.click(field);
          await user.click(await screen.findByRole("option", { name: published.label }));
        }
        const shown = field.textContent;

        await act(async () => invalidateSessionRepositoryCache("workspace-1"));
        expect(screen.getByRole("combobox", { name: "Workflow" })).toHaveTextContent(shown!);
        if (!chosen) expect(screen.getByRole("combobox", { name: "Workflow" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
        expect(screen.queryByText(/The selected workflow changed/)).toBeNull();

        await act(async () => invalidateSessionRepositoryCache("workspace-1"));
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Start session" })).toBeEnabled(),
        );
        expect(screen.getByRole("combobox", { name: "Workflow" })).toHaveTextContent(shown!);
        expect(screen.getByRole("combobox", { name: "Workflow" })).toBeEnabled();
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it("keeps the workflow catalog hidden until it matches the refreshed definition", async () => {
    const user = userEvent.setup();
    const oldDefinition = "d".repeat(64);
    const newDefinition = "e".repeat(64);
    const options = draftOptions();
    const nextRepository = Promise.withResolvers<
      typeof options & { factoryDefinitionDigest: string }
    >();
    clientMocks.loadSessionRepositoryOptionsFromClient
      .mockResolvedValueOnce({ ...options, factoryDefinitionDigest: oldDefinition })
      .mockReturnValueOnce(nextRepository.promise);
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    const published = {
      workflowId: "00000000-0000-4000-8000-000000000011",
      activationId: "00000000-0000-4000-8000-000000000012",
      label: "Workflow for the new definition",
    };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ definitionDigest: newDefinition, options: [published] }),
      );
    try {
      render(
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open
            userId="user-1"
            workspaceId="workspace-1"
            workspaceSlug="acme"
          />
        </OverlayProvider>,
      );
      await user.type(screen.getByLabelText("Prompt"), "Build from the current definition");
      await waitFor(() =>
        expect(clientMocks.loadSessionRepositoryOptionsFromClient).toHaveBeenCalledTimes(2),
      );
      expect(screen.queryByRole("combobox", { name: "Workflow" })).toBeNull();

      await act(async () =>
        nextRepository.resolve({ ...options, factoryDefinitionDigest: newDefinition }),
      );
      await user.click(await screen.findByRole("combobox", { name: "Workflow" }));
      await user.click(await screen.findByRole("option", { name: published.label }));
      await user.click(screen.getByRole("button", { name: "Start session" }));

      await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce());
      expect(clientMocks.createSessionFromClient.mock.calls[0][0]).toMatchObject({
        factoryDefinitionDigest: newDefinition,
        workflowSelection: {
          workflowId: published.workflowId,
          activationId: published.activationId,
        },
      });
    } finally {
      fetch.mockRestore();
    }
  });

  it("can clear a selected workflow when refreshed options lose the active definition", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000009";
    const published = {
      workflowId: "00000000-0000-4000-8000-000000000011",
      activationId: "00000000-0000-4000-8000-000000000012",
      label: "Published workflow",
    };
    const options = draftOptions();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...options,
      factoryDefinitionDigest: "d".repeat(64),
    });
    clientMocks.createSessionFromClient.mockResolvedValue({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ definitionDigest: "d".repeat(64), options: [published] }),
      );

    try {
      render(
        <OverlayProvider>
          <CreateSessionDialog
            creationScope={pinnedScope}
            onClose={vi.fn()}
            open
            userId="user-1"
            workspaceId={workspaceId}
            workspaceSlug="acme"
          />
        </OverlayProvider>,
      );
      await user.type(screen.getByLabelText("Prompt"), "Keep this draft");
      const selector = await screen.findByRole("combobox", { name: "Workflow" });
      await user.click(selector);
      await user.click(await screen.findByRole("option", { name: published.label }));
      expect(selector).toHaveTextContent(published.label);

      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(options);
      act(() => invalidateSessionRepositoryCache(workspaceId));
      expect(await screen.findByText(/The selected workflow changed/)).toBeVisible();
      await waitFor(() =>
        expect(
          getSessionRepositorySnapshot({
            factoryId: pinnedScope.factory.id,
            userId: "user-1",
            workspaceId,
          }),
        ).toMatchObject({
          data: options,
          isStale: false,
        }),
      );
      await user.click(selector);
      expect(screen.queryByRole("option", { name: published.label })).toBeNull();
      await user.click(await screen.findByRole("option", { name: "Default pipeline" }));
      await user.click(screen.getByRole("button", { name: "Start session" }));

      await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce());
      const [input] = clientMocks.createSessionFromClient.mock.calls[0];
      expect(input).toMatchObject({ promptMd: "Keep this draft" });
      expect(input).not.toHaveProperty("workflowSelection");
      expect(input).not.toHaveProperty("factoryDefinitionDigest");
    } finally {
      fetch.mockRestore();
    }
  });

  it("blocks keyboard submission while cached repository options are stale", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const userId = "00000000-0000-4000-8000-000000000002";
    const repositoryResult = {
      ...scopedOptionFields,
      defaultGithubRepositoryId: "repo-1",
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [{ fullName: "acme/app", id: "repo-1" }],
      stageOptions: [
        {
          description: "Plan the work",
          id: "00000000-0000-4000-8000-000000000011",
          name: "Plan",
          position: 1,
        },
      ],
    };

    await loadSessionRepositories(
      { factoryId: pinnedScope.factory.id, userId, workspaceId },
      { load: async () => repositoryResult, now: Date.now() },
    );
    invalidateSessionRepositoryCache(workspaceId);
    clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(
      () => new Promise(() => undefined),
    );

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId={userId}
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    await user.type(screen.getByLabelText("Prompt"), "Build the dashboard");
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();

    await user.keyboard("{Meta>}{Enter}{/Meta}");

    expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
    expect(
      screen.getByText("Refresh session options first.").closest('[role="status"]'),
    ).toBeVisible();
  });

  it("keeps the populated layout while stale options revalidate, but blocks submission", async () => {
    const user = userEvent.setup();
    const workspaceId = "00000000-0000-4000-8000-000000000001";
    const userId = "00000000-0000-4000-8000-000000000002";
    const repositoryResult = {
      ...scopedOptionFields,
      defaultGithubRepositoryId: "repo-1",
      pipelineId: "00000000-0000-4000-8000-000000000010",
      repositoryOptions: [
        { fullName: "acme/app", id: "repo-1" },
        { fullName: "acme/api", id: "repo-2" },
      ],
      stageOptions: [
        { description: "", id: "00000000-0000-4000-8000-000000000011", name: "Plan", position: 1 },
        { description: "", id: "00000000-0000-4000-8000-000000000012", name: "Build", position: 2 },
      ],
    };
    const key = { factoryId: pinnedScope.factory.id, userId, workspaceId };

    await loadSessionRepositories(key, { load: async () => repositoryResult, now: Date.now() });
    invalidateSessionRepositoryCache(workspaceId);
    let resolveRefresh: (value: typeof repositoryResult) => void = () => undefined;
    clientMocks.loadSessionRepositoryOptionsFromClient.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    render(
      <OverlayProvider>
        <CreateSessionDialog
          creationScope={pinnedScope}
          onClose={vi.fn()}
          open
          userId={userId}
          workspaceId={workspaceId}
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    expect(getSessionRepositorySnapshot(key)).toMatchObject({ isStale: true });
    expect(screen.getByRole("button", linkLinearIssue)).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Repository" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Stages" })).toBeVisible();
    expect(screen.queryByText("Loading session options…")).toBeNull();
    expect(screen.getByText("Refreshing session options…")).toBeVisible();

    await user.type(screen.getByLabelText("Prompt"), "Build the dashboard");
    const start = screen.getByRole("button", { name: "Start session" });
    expect(start).toBeDisabled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();

    await act(async () => resolveRefresh(repositoryResult));
    await waitFor(() => expect(start).toBeEnabled());
    expect(screen.queryByText("Refreshing session options…")).toBeNull();
  });
});

function DraftHarness({
  userId = "user-1",
  workspaceId = "workspace-1",
  launchKey,
}: {
  userId?: string;
  workspaceId?: string;
  launchKey?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <OverlayProvider>
      <button onClick={() => setOpen(true)}>Reopen composer</button>
      <CreateSessionDialog
        creationScope={pinnedScope}
        launchKey={launchKey}
        open={open}
        onClose={() => setOpen(false)}
        userId={userId}
        workspaceId={workspaceId}
        workspaceSlug="acme"
      />
    </OverlayProvider>
  );
}

const routingRuleId = "00000000-0000-4000-8000-000000000071";
const routingTarget = `${routingRuleId}:rule_fallback`;
const routingReason = "Exercise the reviewed fallback for this task.";

function draftOptions() {
  return {
    ...scopedOptionFields,
    defaultGithubRepositoryId: "repo-1",
    pipelineId: "pipeline-1",
    repositoryOptions: [{ id: "repo-1", fullName: "acme/app" }],
    stageOptions: [{ id: "stage-1", name: "Plan", position: 1, description: "Plan the work" }],
  };
}

function draftOptionsWithRepositoryChoice() {
  const options = draftOptions();
  return {
    ...options,
    repositoryOptions: [...options.repositoryOptions, { id: "repo-2", fullName: "acme/other" }],
  };
}

function routingOptions(activationNumber: number) {
  return {
    ...draftOptions(),
    factoryDefinitionDigest: "d".repeat(64),
    routingOverrideOptions: {
      activationNumber,
      targets: [
        {
          stageId: "stage-1",
          ruleId: routingRuleId,
          target: "rule_fallback",
          modelKey: "openai/gpt-5.5",
          harness: "codex",
          workerRuntime: "node",
        },
      ],
    },
  };
}

function prepareDraftOptions() {
  clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(draftOptions());
  clientMocks.uploadSessionAttachmentFromClient.mockResolvedValue({
    contentType: "image/png",
    fileName: "draft.png",
    id: "attachment-1",
    sizeBytes: 8,
  });
}

function OptimisticDraftHarness() {
  const [open, setOpen] = useState(true);
  const [preview, setPreview] = useState<SessionCreationPreview | null>(null);
  return (
    <OverlayProvider>
      <button onClick={() => setOpen(true)}>Reopen composer</button>
      <main>{preview?.content ?? <h1>Workspace</h1>}</main>
      <CreateSessionDialog
        creationScope={pinnedScope}
        open={open}
        onClose={() => setOpen(false)}
        onReopen={() => setOpen(true)}
        onPreviewChange={setPreview}
        userId="user-1"
        workspaceId="workspace-1"
        workspaceSlug="acme"
      />
    </OverlayProvider>
  );
}

describe("optimistic session creation", () => {
  it("keeps the original request when replay access is denied without a creation receipt", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient
      .mockRejectedValueOnce(new TypeError("Dropped response"))
      .mockRejectedValueOnce(
        Object.assign(new Error("You can’t start a session with these factory settings."), {
          code: "factory_access_denied",
          status: 403,
          creationRejected: true,
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("Already created"), {
          code: "session_request_conflict",
          status: 409,
        }),
      );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await user.click(await screen.findByRole("button", { name: "Retry original request" }));
    expect(await screen.findByText(/Couldn’t check the original request/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Build a useful thing");
    await user.click(screen.getByRole("button", { name: "Retry original request" }));
    expect(await screen.findByText(/A session was already created for that request/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry original request" })).toBeNull();
    const [original, deniedReplay, conflictReplay] = clientMocks.createSessionFromClient.mock.calls;
    expect(deniedReplay[0]).toEqual(original[0]);
    expect(conflictReplay[0]).toEqual(original[0]);
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it("lets browser history navigation win before the new pathname commits", async () => {
    prepareDraftOptions();
    let finish!: (value: unknown) => void;
    clientMocks.createSessionFromClient.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    act(() => window.dispatchEvent(new PopStateEvent("popstate")));
    await act(async () => finish({ canonicalUrl: "/w/acme/sessions/42", number: 42 }));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
    expect(screen.queryByText(/Session #42 created\./)).toBeNull();
  });

  it("keeps a background recovery available after New session opens a fresh draft", async () => {
    prepareDraftOptions();
    let fail!: (error: Error) => void;
    clientMocks.createSessionFromClient.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await user.click(await screen.findByRole("button", { name: /Back to workspace/ }));
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(await screen.findByText("Check your session request")).toBeVisible();
    await user.click(screen.getByText("Reopen composer"));
    const freshDialog = await screen.findByRole("dialog");
    expect(within(freshDialog).getByLabelText("Prompt")).toHaveValue("");
    expect(screen.getByText("Check your session request")).toBeVisible();
    await user.click(within(freshDialog).getByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Open draft" }));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Build a useful thing");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retry original request" })).toBeEnabled(),
    );
    const [original] = clientMocks.createSessionFromClient.mock.calls;
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    await user.click(screen.getByRole("button", { name: "Retry original request" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/w/acme/sessions/42"));
    const replayed = clientMocks.createSessionFromClient.mock.calls[1]![0];
    expect(replayed).toEqual(original[0]);
    expect(screen.queryByRole("button", { name: "Open draft" })).toBeNull();
  });
  it("opens a fresh composer while the first session keeps creating in the background", async () => {
    prepareDraftOptions();
    let finish!: (value: unknown) => void;
    clientMocks.createSessionFromClient.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Without a title field, the pending session is named after the prompt.
    const heading = await screen.findByRole("heading", { level: 1, name: "Build a useful thing" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByRole("heading", { name: "Prompt" }).nextElementSibling).toHaveTextContent(
      "Build a useful thing",
    );
    expect(screen.getByRole("img", { name: "draft.png" })).toBeVisible();
    expect(screen.getByText("Creating session…")).toBeVisible();
    expect(router.push).not.toHaveBeenCalled();
    const result = await axe.run(screen.getByRole("main"), {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations).toEqual([]);
    await user.click(screen.getByText("Reopen composer"));
    const freshDialog = await screen.findByRole("dialog");
    expect(within(freshDialog).getByLabelText("Prompt")).toHaveValue("");
    expect(screen.queryByText("Creating session…")).toBeNull();
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledOnce();
    await user.click(within(freshDialog).getByRole("button", { name: "Close" }));
    await act(async () => finish({ canonicalUrl: "/w/acme/sessions/42", number: 42 }));
    // The detached request finishes in the background without hijacking the page
    // or announcing a success toast the user has already navigated away from.
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
    expect(screen.queryByText(/Session #42 created\./)).toBeNull();
    expect(heading).not.toBeVisible();
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it("uploads replacement images after an attachment conflict in the background", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient.mockRejectedValueOnce(
      Object.assign(new Error("Images expired"), { code: "session_attachments_changed" }),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
      id: "replacement-attachment",
      contentType: "image/png",
      fileName: "draft.png",
      sizeBytes: 8,
    });
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByText(/Refreshing changed or expired images/);
    await waitFor(() =>
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(2),
    );
    await screen.findByText(/8 B · Ready/);
    expect(clientMocks.deletePendingSessionAttachmentFromClient).toHaveBeenCalledWith({
      attachmentId: "attachment-1",
      workspaceId: "workspace-1",
    });
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() =>
      expect(clientMocks.createSessionFromClient).toHaveBeenLastCalledWith(
        expect.objectContaining({ attachmentIds: ["replacement-attachment"] }),
      ),
    );
  });

  it("uploads replacements for images bound by a request that was already created", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient.mockRejectedValueOnce(
      Object.assign(new Error("Already created"), {
        code: "session_request_conflict",
        status: 409,
      }),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
      id: "replacement-attachment",
      contentType: "image/png",
      fileName: "draft.png",
      sizeBytes: 8,
    });
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByText(/A session was already created for that request/);
    await waitFor(() =>
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(2),
    );
    await screen.findByText(/8 B · Ready/);
    // The created session owns the original image, so it is never deleted.
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() =>
      expect(clientMocks.createSessionFromClient).toHaveBeenLastCalledWith(
        expect.objectContaining({ attachmentIds: ["replacement-attachment"] }),
      ),
    );
  });

  it("restores an editable draft after rejection and starts a fresh request after correction", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient.mockRejectedValueOnce(
      Object.assign(new Error("Choose another repository"), { creationRejected: true }),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByText("Choose another repository");
    expect(screen.getByLabelText("Prompt")).toBeEnabled();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Build a useful thing");
    expect(screen.getByText(/8 B · Ready/)).toBeVisible();
    const original = clientMocks.createSessionFromClient.mock.calls[0]![0];
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    await user.type(screen.getByLabelText("Prompt"), " with tests");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2));
    expect(clientMocks.createSessionFromClient.mock.calls[1]![0].requestId).not.toBe(
      original.requestId,
    );
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it("names the overridden stage under per-stage routing", async () => {
    const planStageId = "00000000-0000-4000-8000-000000000081";
    const buildStageId = "00000000-0000-4000-8000-000000000082";
    const buildRuleId = "00000000-0000-4000-8000-000000000083";
    prepareDraftOptions();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue({
      ...draftOptions(),
      factoryDefinitionDigest: "d".repeat(64),
      stageOptions: [
        { id: planStageId, name: "Plan", position: 1, description: "Plan the work" },
        { id: buildStageId, name: "Build", position: 2, description: "Build it" },
      ],
      routingOverrideOptions: {
        activationNumber: 2,
        stageScoped: true,
        targets: [
          {
            stageId: planStageId,
            ruleId: routingRuleId,
            target: "primary",
            modelKey: "openai/gpt-5.5",
            harness: "codex",
            workerRuntime: "node",
            definitionRevisionId: "11111111-0000-4000-8000-000000000084",
          },
          {
            stageId: buildStageId,
            ruleId: buildRuleId,
            target: "primary",
            modelKey: "openai/gpt-5.5",
            harness: "codex",
            workerRuntime: "node",
            definitionRevisionId: "22222222-0000-4000-8000-000000000085",
          },
        ],
      },
    });
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await user.type(await screen.findByLabelText("Prompt"), "Plan and build");
    await user.click(await screen.findByRole("combobox", { name: "Routing for one stage" }));
    expect(screen.getByRole("option", { name: /^Plan stage · Primary/ })).toBeVisible();
    // Two targets on one model differ by their benchmark definition revision.
    expect(
      screen.getByRole("option", {
        name: "Plan stage · Primary · openai/gpt-5.5 · Codex · Node.js · revision 11111111",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("option", {
        name: "Build stage · Primary · openai/gpt-5.5 · Codex · Node.js · revision 22222222",
      }),
    ).toBeVisible();
    await user.click(screen.getByRole("option", { name: /^Build stage · Primary/ }));
    await user.type(screen.getByLabelText("Reason for override"), routingReason);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(1));
    expect(clientMocks.createSessionFromClient.mock.calls[0]![0].routingOverride).toStrictEqual({
      expectedActivationNumber: 2,
      ruleId: buildRuleId,
      target: "primary",
      reason: routingReason,
      stageId: buildStageId,
    });
  });

  it("replays an uncertain request exactly, even after attachment expiry and an options refresh", async () => {
    prepareDraftOptions();
    clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(routingOptions(2));
    clientMocks.createSessionFromClient.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    const choice = await screen.findByRole("combobox", { name: "Routing for this session" });
    await user.click(choice);
    await user.click(
      (await screen.findByRole("listbox", { name: "Routing for this session" })).querySelector(
        `[role="option"][data-value="${routingTarget}"]`,
      ) as HTMLElement,
    );
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
    await user.type(screen.getByLabelText("Reason for override"), routingReason);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByText(/A session may already exist/);
    expect(screen.getByLabelText("Prompt")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard draft" })).toBeDisabled();
    const original = clientMocks.createSessionFromClient.mock.calls[0]![0];
    expect(original.requestId).toEqual(expect.any(String));
    expect(original.routingOverride).toEqual({
      expectedActivationNumber: 2,
      ruleId: routingRuleId,
      target: "rule_fallback",
      reason: routingReason,
    });
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    try {
      await user.click(screen.getByRole("button", { name: "Close" }));
      clientMocks.loadSessionRepositoryOptionsFromClient.mockResolvedValue(routingOptions(3));
      act(() => invalidateSessionRepositoryCache("workspace-1"));
      await user.click(screen.getByText("Reopen composer"));
      clientMocks.createSessionFromClient.mockResolvedValueOnce({
        canonicalUrl: "/w/acme/sessions/42",
        number: 42,
      });
      await user.click(await screen.findByRole("button", { name: "Retry original request" }));
      await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2));
      expect(clientMocks.createSessionFromClient.mock.calls[1]![0]).toEqual(original);
      expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledOnce();
      expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it("requires reselecting an override after a stale activation and preserves the reason", async () => {
    clientMocks.loadSessionRepositoryOptionsFromClient
      .mockResolvedValueOnce(routingOptions(2))
      .mockResolvedValue(routingOptions(3));
    clientMocks.createSessionFromClient
      .mockRejectedValueOnce(
        Object.assign(new Error("The factory activation changed."), {
          code: "session_options_changed",
        }),
      )
      .mockResolvedValueOnce({ canonicalUrl: "/w/acme/sessions/42", number: 42 });
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    const choice = await screen.findByRole("combobox", { name: "Routing for this session" });
    expect(choice).toHaveAttribute("data-value", "");
    await user.type(screen.getByLabelText("Prompt"), "Start the routing task");
    await user.click(choice);
    await user.click(
      (await screen.findByRole("listbox", { name: "Routing for this session" })).querySelector(
        `[role="option"][data-value="${routingTarget}"]`,
      ) as HTMLElement,
    );
    await user.type(screen.getByLabelText("Reason for override"), routingReason);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    expect(
      await screen.findByText("Choose a routing override again or use the routing policy."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
    expect(screen.getByLabelText("Prompt")).toHaveValue("Start the routing task");

    const refreshedChoice = screen.getByRole("combobox", {
      name: "Routing for this session",
    });
    await waitFor(() => expect(refreshedChoice).toBeEnabled());
    await user.click(refreshedChoice);
    await user.click(
      (await screen.findByRole("listbox", { name: "Routing for this session" })).querySelector(
        `[role="option"][data-value="${routingTarget}"]`,
      ) as HTMLElement,
    );
    expect(screen.getByLabelText("Reason for override")).toHaveValue(routingReason);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2));
    const [first, second] = clientMocks.createSessionFromClient.mock.calls.map(
      ([request]) => request,
    );
    expect(first.requestId).not.toEqual(second.requestId);
    expect(second.routingOverride).toEqual({
      ...first.routingOverride,
      expectedActivationNumber: 3,
    });
  });

  it.each(["success", "failure"])(
    "keeps the user in the workspace after leaving the preview on %s",
    async (outcome) => {
      prepareDraftOptions();
      let finish!: (value: unknown) => void;
      let fail!: (error: Error) => void;
      clientMocks.createSessionFromClient.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
          }),
      );
      const user = userEvent.setup();
      render(<OptimisticDraftHarness />);
      await fillImageDraft(user);
      await user.click(screen.getByRole("button", { name: "Start session" }));
      await user.click(await screen.findByRole("button", { name: /Back to workspace/ }));
      await act(async () => {
        if (outcome === "success") finish({ canonicalUrl: "/w/acme/sessions/42", number: 42 });
        else fail(new TypeError("Failed to fetch"));
      });
      expect(screen.getByRole("heading", { name: "Workspace" })).toBeVisible();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(router.push).not.toHaveBeenCalled();
      if (outcome === "success") {
        expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
        expect(screen.queryByText(/Session #42 created\./)).toBeNull();
      } else {
        await user.click(await screen.findByRole("button", { name: "Open draft" }));
        expect(await screen.findByLabelText("Prompt")).toHaveValue("Build a useful thing");
      }
    },
  );

  it("submits a second concurrent session while the first stays in flight", async () => {
    prepareDraftOptions();
    const first = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    const second = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    clientMocks.createSessionFromClient
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    const [firstRequest] = clientMocks.createSessionFromClient.mock.calls[0]!;

    await user.click(screen.getByText("Reopen composer"));
    const freshDialog = await screen.findByRole("dialog");
    await user.type(within(freshDialog).getByLabelText("Prompt"), "Second request");
    const start = within(freshDialog).getByRole("button", { name: "Start session" });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);
    const [secondRequest] = clientMocks.createSessionFromClient.mock.calls[1]!;
    expect(secondRequest.requestId).not.toBe(firstRequest.requestId);
    expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("heading", { level: 1, name: "Second request" })).toBeVisible();

    // The first request settles in the background without hijacking the second.
    await act(async () => first.resolve({ canonicalUrl: "/w/acme/sessions/1", number: 1 }));
    expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
    expect(screen.queryByText(/Session #1 created\./)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Second request" })).toBeVisible();
    expect(router.push).not.toHaveBeenCalled();

    await act(async () => second.resolve({ canonicalUrl: "/w/acme/sessions/2", number: 2 }));
    expect(router.push).toHaveBeenCalledWith("/w/acme/sessions/2");
  });

  it("dismisses a committed preview without a success toast", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient.mockResolvedValueOnce({
      canonicalUrl: "/w/acme/sessions/42",
      number: 42,
    });
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/w/acme/sessions/42"));
    await user.click(await screen.findByRole("button", { name: /Back to workspace/ }));
    expect(router.replace).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
    expect(screen.queryByText("Session #42 created.")).toBeNull();
  });

  it("stays silent when a non-preview creation settles after its scope changes", async () => {
    prepareDraftOptions();
    let finish!: (value: unknown) => void;
    clientMocks.createSessionFromClient.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    const view = render(<DraftHarness launchKey="launch-a" />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    view.rerender(<DraftHarness launchKey="launch-b" />);
    await act(async () => finish({ canonicalUrl: "/w/acme/sessions/42", number: 42 }));
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
    expect(screen.queryByText("Session #42 created.")).toBeNull();
  });

  it("submits a draft only once on a rapid double submit", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient.mockImplementation(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    const start = screen.getByRole("button", { name: "Start session" });
    fireEvent.click(start);
    fireEvent.click(start);
    await waitFor(() => expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(1));
  });

  it("queues every settling background result in order until the dialog closes", async () => {
    prepareDraftOptions();
    const first = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    const second = Promise.withResolvers<{ canonicalUrl: string; number: number }>();
    clientMocks.createSessionFromClient
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));

    await user.click(screen.getByText("Reopen composer"));
    let openDialog = await screen.findByRole("dialog");
    await user.type(within(openDialog).getByLabelText("Prompt"), "Second request");
    const start = within(openDialog).getByRole("button", { name: "Start session" });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);

    await user.click(await screen.findByText("Reopen composer"));
    openDialog = await screen.findByRole("dialog");
    await act(async () => first.reject(new TypeError("Failed to fetch")));
    await act(async () => second.reject(new TypeError("Failed to fetch")));
    expect(screen.queryAllByText("Check your session request")).toHaveLength(0);

    await user.click(within(openDialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getAllByText("Check your session request")).toHaveLength(2));
    expect(screen.getByText(/Build a useful thing/)).toBeVisible();
    expect(screen.getByText(/Second request/)).toBeVisible();
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
  });

  it.each(["pending", "unconfirmed"])(
    "does not delete possibly committed attachments when unmounting a %s request",
    async (state) => {
      prepareDraftOptions();
      let finish!: (value: unknown) => void;
      clientMocks.createSessionFromClient.mockImplementationOnce(() =>
        state === "unconfirmed"
          ? Promise.reject(new TypeError("Failed to fetch"))
          : new Promise((resolve) => {
              finish = resolve;
            }),
      );
      const user = userEvent.setup();
      const view = render(<OptimisticDraftHarness />);
      await fillImageDraft(user);
      await user.click(screen.getByRole("button", { name: "Start session" }));
      if (state === "unconfirmed") await screen.findByText(/A session may already exist/);
      view.unmount();
      if (state === "pending")
        await act(async () => finish({ canonicalUrl: "/w/acme/sessions/42", number: 42 }));
      expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled();
    },
  );
});

async function fillImageDraft(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Prompt"), "Build a useful thing");
  await user.upload(
    screen.getByLabelText("Add images"),
    new File(["png data"], "draft.png", { type: "image/png" }),
  );
  await screen.findByText(/8 B · Ready/);
}

describe("session draft lifetime", () => {
  it("preserves fields and uploaded images after Escape and Close, and discards explicitly", async () => {
    prepareDraftOptions();
    const user = userEvent.setup();
    render(<DraftHarness />);
    await fillImageDraft(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
    await user.click(screen.getByText("Reopen composer"));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Build a useful thing");
    expect(screen.getByText(/8 B · Ready/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(await screen.findByText("Reopen composer"));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Build a useful thing");
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    await waitFor(() =>
      expect(clientMocks.deletePendingSessionAttachmentFromClient).toHaveBeenCalledWith({
        attachmentId: "attachment-1",
        workspaceId: "workspace-1",
      }),
    );
    await user.click(screen.getByText("Reopen composer"));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("");
    expect(screen.queryByText("draft.png")).toBeNull();
  });

  it("retains a failed submission and clears a successful one without deleting committed images", async () => {
    prepareDraftOptions();
    clientMocks.createSessionFromClient
      .mockRejectedValueOnce(Object.assign(new Error("Try again"), { creationRejected: true }))
      .mockResolvedValueOnce({ canonicalUrl: "/w/acme/sessions/42", number: 42 });
    const user = userEvent.setup();
    render(<DraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await screen.findByText("Try again");
    expect(screen.getByLabelText("Prompt")).toHaveValue("Build a useful thing");
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Session #42 created.")).toBeNull();
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
    await user.click(screen.getByText("Reopen composer"));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("");
    expect(screen.queryByText("draft.png")).toBeNull();
  });

  it.each([
    { userId: "user-2", workspaceId: "workspace-1" },
    { userId: "user-1", workspaceId: "workspace-2" },
  ])("clears the draft when its scope changes to %o", async (scope) => {
    prepareDraftOptions();
    const user = userEvent.setup();
    const view = render(<DraftHarness />);
    await fillImageDraft(user);
    view.rerender(<DraftHarness {...scope} />);
    expect(await screen.findByLabelText("Prompt")).toHaveValue("");
    expect(screen.queryByText("draft.png")).toBeNull();
    await waitFor(() =>
      expect(clientMocks.deletePendingSessionAttachmentFromClient).toHaveBeenCalledWith({
        attachmentId: "attachment-1",
        workspaceId: "workspace-1",
      }),
    );
  });
});

it.each(["reopen", "submit"])(
  "renews expired draft images on %s before allowing creation",
  async (trigger) => {
    prepareDraftOptions();
    const user = userEvent.setup();
    render(<DraftHarness />);
    await fillImageDraft(user);
    if (trigger === "reopen") await user.keyboard("{Escape}");

    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
    let finishUpload!: (value: unknown) => void;
    clientMocks.uploadSessionAttachmentFromClient.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishUpload = resolve;
        }),
    );
    try {
      if (trigger === "reopen") await user.click(screen.getByText("Reopen composer"));
      else await user.click(screen.getByRole("button", { name: "Start session" }));
      await waitFor(() =>
        expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(2),
      );
      expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
      expect(clientMocks.createSessionFromClient).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Prompt")).toHaveValue("Build a useful thing");
      finishUpload({
        id: "renewed-attachment",
        contentType: "image/png",
        fileName: "draft.png",
        sizeBytes: 8,
      });
      await screen.findByText(/8 B · Ready/);
      clientMocks.createSessionFromClient.mockResolvedValueOnce({
        canonicalUrl: "/w/acme/sessions/42",
        number: 42,
      });
      await user.click(screen.getByRole("button", { name: "Start session" }));
      await waitFor(() =>
        expect(clientMocks.createSessionFromClient).toHaveBeenCalledWith(
          expect.objectContaining({ attachmentIds: ["renewed-attachment"] }),
        ),
      );
      expect(clientMocks.deletePendingSessionAttachmentFromClient).toHaveBeenCalledWith({
        attachmentId: "attachment-1",
        workspaceId: "workspace-1",
      });
      expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalledWith(
        expect.objectContaining({ attachmentId: "renewed-attachment" }),
      );
    } finally {
      now.mockRestore();
    }
  },
);

it("renews files after an authoritative attachment conflict without duplicating creation", async () => {
  prepareDraftOptions();
  const user = userEvent.setup();
  render(<DraftHarness />);
  await fillImageDraft(user);
  clientMocks.createSessionFromClient.mockRejectedValueOnce(
    Object.assign(new Error("Images expired"), { code: "session_attachments_changed" }),
  );
  clientMocks.uploadSessionAttachmentFromClient.mockResolvedValueOnce({
    id: "replacement-attachment",
    contentType: "image/png",
    fileName: "draft.png",
    sizeBytes: 8,
  });
  await user.click(screen.getByRole("button", { name: "Start session" }));
  await screen.findByText(/Refreshing changed or expired images/);
  await waitFor(() =>
    expect(clientMocks.uploadSessionAttachmentFromClient).toHaveBeenCalledTimes(2),
  );
  await screen.findByText(/8 B · Ready/);
  expect(clientMocks.createSessionFromClient).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Prompt")).toHaveValue("Build a useful thing");
  clientMocks.createSessionFromClient.mockResolvedValueOnce({
    canonicalUrl: "/w/acme/sessions/42",
    number: 42,
  });
  await user.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() =>
    expect(clientMocks.createSessionFromClient).toHaveBeenLastCalledWith(
      expect.objectContaining({ attachmentIds: ["replacement-attachment"] }),
    ),
  );
});

describe("recovering a background failure over an unsent draft", () => {
  it("does not discard the draft the user has since written", async () => {
    prepareDraftOptions();
    let fail!: (error: Error) => void;
    clientMocks.createSessionFromClient.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject)),
    );
    const user = userEvent.setup();
    render(<OptimisticDraftHarness />);
    await fillImageDraft(user);
    await user.click(screen.getByRole("button", { name: "Start session" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A second draft, with its own uploaded image, is written and set aside.
    await user.click(screen.getByText("Reopen composer"));
    clientMocks.uploadSessionAttachmentFromClient.mockResolvedValue({
      contentType: "image/png",
      fileName: "second.png",
      id: "attachment-2",
      sizeBytes: 8,
    });
    await user.type(await screen.findByLabelText("Prompt"), "Second draft");
    await user.upload(
      screen.getByLabelText("Add images"),
      new File(["12345678"], "second.png", { type: "image/png" }),
    );
    await screen.findByText(/8 B · Ready/);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The first request fails and its toast offers the first draft back.
    await act(async () => fail(new TypeError("Failed to fetch")));
    await user.click(await screen.findByRole("button", { name: "Open draft" }));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Build a useful thing");

    // Nobody submitted or discarded the second draft: it must still be there.
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalledWith(
      expect.objectContaining({ attachmentId: "attachment-2" }),
    );

    // It is offered back the same way, and opening it sets the first draft aside again.
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Open draft" }));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Second draft");
    expect(await screen.findByText("second.png")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(await screen.findByRole("button", { name: "Open draft" }));
    expect(await screen.findByLabelText("Prompt")).toHaveValue("Build a useful thing");
    expect(clientMocks.deletePendingSessionAttachmentFromClient).not.toHaveBeenCalled();
  });
});
