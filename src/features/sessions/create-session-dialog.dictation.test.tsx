// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DictationAvailabilityProvider } from "@/components/dictation/dictation-availability-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { resetSessionRepositoryCacheForTests } from "@/features/sessions/session-repository-cache";

const clientMocks = vi.hoisted(() => ({
  createSessionFromClient: vi.fn(),
  deletePendingSessionAttachmentFromClient: vi.fn().mockResolvedValue(undefined),
  loadSessionCreationFactoriesFromClient: vi.fn(),
  loadSessionRepositoryOptionsFromClient: vi.fn(),
  uploadSessionAttachmentFromClient: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/w/acme/sessions",
}));
vi.mock("@/features/sessions/client", () => clientMocks);

import { CreateSessionDialog } from "@/features/sessions/create-session-dialog";

class FakeMediaRecorder {
  static isTypeSupported = vi.fn(() => true);
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    readonly stream: { getTracks: () => Array<{ stop: () => void }> },
    options?: MediaRecorderOptions,
  ) {
    if (options?.mimeType) this.mimeType = options.mimeType;
  }

  start() {
    this.state = "recording";
  }

  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"], { type: this.mimeType }) });
    this.onstop?.();
  }
}

const workspaceId = "00000000-0000-4000-8000-000000000001";
const getUserMedia = vi.fn();
const trackStop = vi.fn();

const repositoryOptions = {
  factoryId: "00000000-0000-4000-8000-000000000020",
  linearIssueLinking: false,
  defaultGithubRepositoryId: "central-repo",
  pipelineId: "central-pipeline",
  repositoryOptions: [{ id: "central-repo", fullName: "example/central" }],
  stageOptions: [{ description: "", id: "central-stage", name: "Plan", position: 1 }],
};

const factory = {
  id: "00000000-0000-4000-8000-000000000020",
  name: "Default factory",
};

function renderDialog(enabled = true) {
  return render(
    <OverlayProvider>
      <DictationAvailabilityProvider enabled={enabled} workspaceId={workspaceId}>
        <CreateSessionDialog
          creationScope={{ kind: "all" }}
          onClose={vi.fn()}
          onPreviewChange={vi.fn()}
          open
          userId="user-1"
          workspaceId={workspaceId}
        />
      </DictationAvailabilityProvider>
    </OverlayProvider>,
  );
}

async function startRecording() {
  fireEvent.click(await screen.findByRole("button", { name: /Dictate/i }));
  await screen.findByRole("button", { name: "Stop" });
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
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

describe("CreateSessionDialog dictation", () => {
  beforeEach(() => {
    getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: trackStop }] });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    clientMocks.loadSessionCreationFactoriesFromClient.mockReset().mockResolvedValue([factory]);
    clientMocks.loadSessionRepositoryOptionsFromClient
      .mockReset()
      .mockResolvedValue(repositoryOptions);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    resetSessionRepositoryCacheForTests();
    document.body.removeAttribute("data-scroll-locked");
    document.body.removeAttribute("style");
  });

  it("separates the Dictate control from the attach actions on the right", async () => {
    renderDialog(true);

    expect(await screen.findByLabelText("Add images")).toBeInTheDocument();
    const trailing = document.querySelector<HTMLElement>("[data-composer-trailing]");
    expect(trailing).not.toBeNull();
    expect(within(trailing as HTMLElement).getByRole("button", { name: /Dictate/i })).toBeVisible();
    expect(within(trailing as HTMLElement).queryByLabelText("Add images")).toBeNull();
  });

  it("hides the Dictate control when dictation is disabled", async () => {
    renderDialog(false);

    expect(await screen.findByLabelText("Add images")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Dictate/i })).not.toBeInTheDocument();
  });

  it("inserts the transcript into the prompt and enables starting", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ text: "draft the release notes" })),
    );
    renderDialog();

    await startRecording();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() =>
      expect(screen.getByLabelText("Prompt")).toHaveValue("draft the release notes"),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start session" })).toBeEnabled(),
    );
  });

  it("blocks submission while a transcript is still in flight", async () => {
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => undefined)));
    renderDialog();

    fireEvent.change(await screen.findByLabelText("Prompt"), {
      target: { value: "Existing draft" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Start session" })).toBeEnabled(),
    );

    await startRecording();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await screen.findByText("Transcribing…");
    expect(screen.getByRole("button", { name: "Start session" })).toBeDisabled();
  });
});
