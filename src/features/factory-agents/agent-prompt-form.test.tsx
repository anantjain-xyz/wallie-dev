// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Link from "next/link";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { BrowserHistory } from "@/components/app-shell/browser-history.fixtures";
import { PortalRootProvider } from "@/components/ui/portal-root";

import { AgentPromptForm } from "./agent-prompt-form";

const { push, pushToast } = vi.hoisted(() => ({ push: vi.fn(), pushToast: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ pushToast }) }));

const scope = {
  workspaceId: "55200000-0000-4000-8000-000000000001",
  factoryId: "55200000-0000-4000-8000-000000000002",
  workspaceSlug: "release",
};
const agentId = "55200000-0000-4000-8000-000000000003";
const revisionId = "55200000-0000-4000-8000-000000000004";
const api = `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/agents`;

beforeEach(() => {
  // A browser that can hold Back; without one the form warns that it may not ask.
  const entry = { key: "editor", url: window.location.href };
  vi.stubGlobal("navigation", new BrowserHistory([entry], entry));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  push.mockReset();
  pushToast.mockReset();
});

it("keeps a conflicted draft, shows the latest text, and retries only from the reviewed base", async () => {
  const fetch = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(
      Response.json({ error: "Stale revision.", code: "stale_revision" }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ error: "Temporarily unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        revisions: [
          {
            id: revisionId,
            agent_id: agentId,
            revision_number: 3,
            prompt_md: "Another editor’s text",
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          revision: { id: revisionId, agent_id: agentId, revision_number: 4 },
        },
        { status: 201 },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  render(
    <AgentPromptForm
      {...scope}
      form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
      listQuery={{ q: "release" }}
    />,
  );

  expect(screen.getByText("Editing from revision 2")).toBeVisible();
  const textarea = screen.getByRole("textbox", { name: "Implementation prompt" });
  const save = screen.getByRole("button", { name: "Save prompt revision" });
  fireEvent.change(textarea, { target: { value: "My draft\n  with formatting" } });
  fireEvent.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("Your edits are still here");
  expect(save).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Load latest revision" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load the latest revision"),
  );
  expect(textarea).toHaveValue("My draft\n  with formatting");
  fireEvent.click(screen.getByRole("button", { name: "Load latest revision" }));
  expect(await screen.findByText("Another editor’s text")).toBeVisible();
  expect(textarea).toHaveValue("My draft\n  with formatting");
  expect(save).toBeDisabled();

  fireEvent.click(
    screen.getByRole("button", { name: "Keep my edits and use revision 3 as the base" }),
  );
  expect(textarea).toHaveValue("My draft\n  with formatting");
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await waitFor(() =>
    expect(push).toHaveBeenCalledWith(
      `/w/release/agents/${agentId}?factory=${scope.factoryId}&q=release&revision=${revisionId}#put-into-use`,
    ),
  );
  const revisions = `${api}/${agentId}/prompt-revisions`;
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    revisions,
    `${revisions}?limit=1`,
    `${revisions}?limit=1`,
    revisions,
  ]);
  for (const [index, expectedRevisionNumber] of [
    [0, 2],
    [3, 3],
  ]) {
    expect(JSON.parse(String(fetch.mock.calls[index][1].body))).toEqual({
      expectedRevisionNumber,
      promptMd: "My draft\n  with formatting",
    });
  }
  expect(pushToast).toHaveBeenCalledWith({
    title: "Prompt revision 4 saved. The release hasn’t changed.",
    tone: "success",
  });
});

it("warns about leaving with an unsaved draft without losing the text", async () => {
  render(
    <>
      <Link href="/w/release/agents">Back to agents</Link>
      <AgentPromptForm
        {...scope}
        form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
      />
    </>,
    { wrapper: PortalRootProvider },
  );
  const textarea = screen.getByRole("textbox", { name: "Implementation prompt" });
  const unload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(unload()).toBe(true);
  fireEvent.change(textarea, { target: { value: "Keep my changes" } });
  expect(unload()).toBe(false);
  expect(fireEvent.click(screen.getByRole("link", { name: "Back to agents" }))).toBe(false);
  const dialog = await screen.findByRole("alertdialog", {
    name: "Leave without saving this prompt?",
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
  expect(push).not.toHaveBeenCalled();
  expect(textarea).toHaveValue("Keep my changes");
  fireEvent.click(screen.getByRole("link", { name: "Back to agents" }));
  fireEvent.click(
    within(
      await screen.findByRole("alertdialog", { name: "Leave without saving this prompt?" }),
    ).getByRole("button", { name: "Discard and leave" }),
  );
  expect(push).toHaveBeenCalledWith("/w/release/agents");
  push.mockClear();
  fireEvent.change(textarea, { target: { value: "Starting prompt" } });
  expect(unload()).toBe(true);
});

it("asks in a dialog before a link leaves a new agent that is not created yet", async () => {
  render(
    <>
      <Link href="/w/release/agents">Back to agents</Link>
      <AgentPromptForm {...scope} form={{ kind: "create" }} />
    </>,
    { wrapper: PortalRootProvider },
  );
  const name = screen.getByLabelText("Agent name");
  const leave = () => fireEvent.click(screen.getByRole("link", { name: "Back to agents" }));
  const answer = async (button: string) => {
    const title = "Leave without creating this agent?";
    const dialog = await screen.findByRole("alertdialog", { name: title });
    fireEvent.click(within(dialog).getByRole("button", { name: button }));
  };
  fireEvent.change(name, { target: { value: "Reviewer" } });
  leave();
  await answer("Keep editing");
  expect(push).not.toHaveBeenCalled();
  expect(name).toHaveValue("Reviewer");
  leave();
  await answer("Discard and leave");
  expect(push).toHaveBeenCalledExactlyOnceWith("/w/release/agents");
});

it("checks an unconfirmed create at its exact identifier without replay or renaming", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ error: "Request outcome unknown." }, { status: 504 }))
    .mockResolvedValueOnce(
      Response.json({ agents: [{ id: agentId, name: "Sketch helper", slug: "sketch-helper" }] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        revisions: [
          {
            id: revisionId,
            agent_id: agentId,
            revision_number: 1,
            prompt_md: "Check the caption.",
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", fetch);
  render(<AgentPromptForm {...scope} form={{ kind: "create" }} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Agent name" }), {
    target: { value: "Sketch helper" },
  });
  const prompt = screen.getByRole("textbox", { name: "Implementation prompt" });
  fireEvent.change(prompt, { target: { value: "Check the caption." } });
  fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
  await screen.findByText(/Couldn’t confirm the saved prompt revision/);
  expect(prompt).toHaveValue("Check the caption.");
  expect(screen.getByRole("button", { name: "Create agent" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Check saved prompt" }));
  await waitFor(() => expect(push).toHaveBeenCalledOnce());
  expect(fetch.mock.calls.map(([url, request]) => [url, request?.method ?? "GET"])).toEqual([
    [api, "POST"],
    [`${api}?slug=sketch-helper&limit=1`, "GET"],
    [`${api}/${agentId}/prompt-revisions?beforeRevisionNumber=2&limit=1`, "GET"],
  ]);
});

it("suggests an editable identifier and retries a generated collision without changing the user's prompt", async () => {
  const fetch = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(
      Response.json({ error: "Identifier in use.", code: "identifier_in_use" }, { status: 409 }),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          revision: { id: revisionId, agent_id: agentId, revision_number: 1 },
        },
        { status: 201 },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  render(<AgentPromptForm {...scope} form={{ kind: "create" }} />);
  fireEvent.change(screen.getByLabelText("Agent name"), { target: { value: "Rélease Review" } });
  expect(screen.queryByText("Advanced", { exact: true })).not.toBeInTheDocument();
  expect(
    screen.getByText("The name and identifier cannot be changed after the agent is created."),
  ).toBeVisible();
  const identifier = screen.getByLabelText("Identifier");
  expect(identifier).toBeVisible();
  expect(identifier).toHaveValue("release-review");
  fireEvent.change(identifier, { target: { value: "weekly-review" } });
  fireEvent.change(screen.getByLabelText("Agent name"), { target: { value: "Rélease Review v2" } });
  expect(identifier).toHaveValue("weekly-review");
  fireEvent.change(identifier, { target: { value: "" } });
  expect(identifier).toHaveValue("release-review-v2");
  fireEvent.change(screen.getByLabelText("Implementation prompt"), {
    target: { value: "Synthetic review instructions" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
  await waitFor(() => expect(push).toHaveBeenCalledOnce());
  expect(fetch.mock.calls.map(([url, request]) => [url, JSON.parse(String(request.body))])).toEqual(
    [
      [
        api,
        {
          name: "Rélease Review v2",
          slug: "release-review-v2",
          promptMd: "Synthetic review instructions",
        },
      ],
      [
        api,
        {
          name: "Rélease Review v2",
          slug: expect.stringMatching(/^release-review-v2-[a-f0-9]{8}$/),
          promptMd: "Synthetic review instructions",
        },
      ],
    ],
  );
});

it("enables saving only once the text differs from the latest revision and counts characters", () => {
  render(
    <AgentPromptForm
      {...scope}
      form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
    />,
  );
  const textarea = screen.getByRole("textbox", { name: "Implementation prompt" });
  const save = screen.getByRole("button", { name: "Save prompt revision" });
  expect(save).toBeDisabled();
  expect(save).not.toHaveClass("ui-button-primary");
  expect(screen.getByText("15 of 20,000 characters")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("No unsaved edits");
  expect(textarea).toHaveAttribute("rows", "18");

  fireEvent.change(textarea, { target: { value: "Starting prompt, edited" } });
  expect(save).toBeEnabled();
  expect(save).toHaveClass("ui-button-primary");
  expect(screen.getByText("23 of 20,000 characters")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Unsaved edits, based on revision 2");

  fireEvent.change(textarea, { target: { value: "Starting prompt" } });
  expect(save).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("No unsaved edits");
});

it("follows the state in step 2: pin the latest revision, wait for a save, or nothing to do", () => {
  const release = {
    releaseNumber: 4,
    inRelease: { revision: 1, href: "/w/release/agents/x?revision=one#prompt-revision" },
    pinHref: "/w/release/definition?implementationAgent=two#definition-section-agent",
    canPin: true,
    archived: false,
    isDefault: false,
    workflowsHref: "/w/release/workflows",
  };
  const view = render(
    <AgentPromptForm
      {...scope}
      form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
      release={release}
    />,
  );
  expect(screen.getByRole("heading", { name: "Put it into use" })).toBeVisible();
  expect(screen.getByText("Revision 2 is saved but not in the release")).toBeVisible();
  const pin = screen.getByRole("link", { name: "Pin revision 2 in Runtime & Releases" });
  expect(pin).toHaveAttribute("href", release.pinHref);
  expect(pin).toHaveClass("ui-button-primary");
  expect(screen.getByRole("link", { name: "Revision 1 · Release #4" })).toHaveAttribute(
    "href",
    release.inRelease.href,
  );
  expect(screen.getByRole("link", { name: "Not pinned" })).toHaveAttribute("href", "#put-into-use");
  expect(screen.getByRole("link", { name: "Open Workflows" })).toHaveAttribute(
    "href",
    release.workflowsHref,
  );

  fireEvent.change(screen.getByRole("textbox", { name: "Implementation prompt" }), {
    target: { value: "Edited" },
  });
  expect(screen.getByText("Save your edits first")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Pin revision/ })).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Pin revision 3 in Runtime & Releases" }),
  ).toBeDisabled();
  expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(1);
  view.unmount();

  render(
    <AgentPromptForm
      {...scope}
      form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
      release={{ ...release, inRelease: { revision: 2, href: null } }}
    />,
  );
  expect(screen.getByText("New sessions run revision 2")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Pin revision/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Not pinned" })).not.toBeInTheDocument();
  expect(document.querySelectorAll(".ui-button-primary")).toHaveLength(0);
});

it("pins the newer revision once conflict recovery has loaded it", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        Response.json({ error: "Stale revision.", code: "stale_revision" }, { status: 409 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          revisions: [
            {
              id: revisionId,
              agent_id: agentId,
              revision_number: 3,
              prompt_md: "Another editor’s text",
            },
          ],
        }),
      ),
  );
  render(
    <AgentPromptForm
      {...scope}
      form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
      release={{
        releaseNumber: 4,
        inRelease: { revision: 1, href: null },
        pinHref: "/w/release/definition?implementationAgent=two#definition-section-agent",
        canPin: true,
        archived: false,
        isDefault: false,
        workflowsHref: "/w/release/workflows",
      }}
    />,
  );
  const textarea = screen.getByRole("textbox", { name: "Implementation prompt" });
  fireEvent.change(textarea, { target: { value: "My draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Save prompt revision" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load latest revision" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Keep my edits and use revision 3 as the base" }),
  );
  // Dropping the edits leaves revision 3 as the saved text, so step 2 offers to pin it.
  fireEvent.change(textarea, { target: { value: "Another editor’s text" } });

  expect(screen.getByText("Revision 3 is saved but not in the release")).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Pin revision 3 in Runtime & Releases" }),
  ).toHaveAttribute(
    "href",
    `/w/release/definition?factory=${scope.factoryId}&implementationAgent=${revisionId}#definition-section-agent`,
  );
});

it("asks for an owner or admin instead of offering the pin to a prompt manager", () => {
  render(
    <AgentPromptForm
      {...scope}
      form={{ kind: "revise", agentId, revision: 2, prompt: "Starting prompt" }}
      release={{
        releaseNumber: null,
        inRelease: null,
        pinHref: null,
        canPin: false,
        archived: false,
        isDefault: true,
        workflowsHref: "/w/release/workflows",
      }}
    />,
  );
  expect(screen.getByText("No unsaved edits")).toBeVisible();
  expect(screen.getByText("None yet")).toBeVisible();
  expect(screen.getByText("Ask a workspace owner or admin to pin revision 2.")).toBeVisible();
  expect(screen.getByText(/For runs without a pinned prompt.*Revision 1/)).toBeVisible();
  expect(screen.queryByRole("link", { name: /Pin revision/ })).not.toBeInTheDocument();
});
