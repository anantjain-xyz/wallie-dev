// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import {
  DiagnosisButton,
  DiagnosisProgress,
  DismissGroupButton,
  FailureGroupActions,
  RenameGroupButton,
  ReviewOutcome,
  SplitPanel,
  SplitToggle,
  type DiagnosisAgent,
  type SplitPage,
} from "./failure-group-review";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  refresh.mockClear();
});

const reviewed = (disposition: string, label: string | null = null) =>
  Response.json({
    review: { revision: 2, disposition, label, can_review: disposition === "open" },
    split_cohort_ids: [],
  });

function Actions({
  children,
  split = null,
  agents = [],
  label = null,
  revision = 1,
}: {
  children: ReactNode;
  split?: SplitPage | null;
  agents?: DiagnosisAgent[];
  label?: string | null;
  revision?: number;
}) {
  return (
    <OverlayProvider>
      <FailureGroupActions
        agents={agents}
        diagnosisEndpoint="/diagnoses-for-group"
        diagnosisReadEndpoint="/diagnoses"
        endpoint="/review"
        label={label}
        revision={revision}
        split={split}
      >
        {children}
      </FailureGroupActions>
    </OverlayProvider>
  );
}

it("submits runs selected on different pages and clears selections when membership changes", async () => {
  const digest = "a".repeat(64);
  const first = { id: "63400000-0000-4000-8000-000000000001", label: "Run one" };
  const second = { id: "63400000-0000-4000-8000-000000000002", label: "Run two" };
  const fetchMock = vi.fn().mockResolvedValue(reviewed("split"));
  vi.stubGlobal("fetch", fetchMock);

  function view(run: typeof first, membershipDigest = digest) {
    return (
      <Actions split={{ digest: membershipDigest, runs: [run], firstPage: null, nextPage: null }}>
        <SplitToggle />
        <SplitPanel />
        <ReviewOutcome />
      </Actions>
    );
  }

  const { rerender } = render(view(first));
  const toggle = screen.getByRole("button", { name: "Select runs" });
  expect(toggle).toHaveProperty("ariaExpanded", "false");
  fireEvent.click(toggle);
  expect(toggle).toHaveProperty("ariaExpanded", "true");
  fireEvent.click(screen.getByRole("checkbox", { name: first.label }));
  rerender(view(second));
  expect(screen.getByText("1 run selected")).toBeTruthy();
  expect(
    within(screen.getByRole("list", { name: "Selected runs across pages" })).getByText(first.label),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: second.label }));
  expect(screen.getByText("2 runs selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Split group" }));
  await screen.findByText("Group split.");
  expect(fetchMock).toHaveBeenCalledWith(
    "/review",
    expect.objectContaining({
      body: expect.stringContaining(`"selectedRunIds":["${first.id}","${second.id}"]`),
    }),
  );
  expect(refresh).toHaveBeenCalled();

  rerender(view(first, "b".repeat(64)));
  fireEvent.click(screen.getByRole("button", { name: "Select runs" }));
  expect(screen.getByText("0 runs selected")).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: first.label })).toHaveProperty("checked", false);
});

it("requires explicit confirmation and keeps dismissal pending until a response", async () => {
  let finish!: (result: Response) => void;
  const fetchMock = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  render(
    <Actions>
      <DismissGroupButton />
    </Actions>,
  );
  const trigger = screen.getByRole("button", { name: "Dismiss group" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("Run evidence stays available.");
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Dismiss group" }),
  );
  expect(screen.getByRole("button", { name: "Dismissing…" })).toHaveProperty("disabled", true);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledWith(
    "/review",
    expect.objectContaining({ body: expect.stringContaining('"action":"dismiss"') }),
  );
  finish(reviewed("dismissed"));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

it("renames the group from a dialog and saves against the reloaded revision after a conflict", async () => {
  const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
    Promise.resolve(
      JSON.parse(String(init!.body)).expectedRevision === 2
        ? reviewed("open", "Flaky checks")
        : Response.json({ error: "This group changed. Reload it before saving." }, { status: 409 }),
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  const view = (revision: number) => (
    <Actions label="Old name" revision={revision}>
      <RenameGroupButton currentName="Old name" />
      <ReviewOutcome />
    </Actions>
  );
  const { rerender } = render(view(1));
  fireEvent.click(screen.getByRole("button", { name: "Rename group" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename group" });
  const name = within(dialog).getByRole("textbox", { name: "Group name" });
  expect(name).toHaveProperty("value", "Old name");
  fireEvent.change(name, { target: { value: "Flaky checks" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save name" }));
  expect(await within(dialog).findByRole("alert")).toHaveProperty(
    "textContent",
    "This group changed. Reload it before saving.",
  );
  expect(within(dialog).getByRole("button", { name: "Save name" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Reload group" }));
  expect(refresh).toHaveBeenCalledOnce();
  // The refresh delivers the group's new revision.
  rerender(view(2));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Group name" }), {
    target: { value: "Flaky checks" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Name saved.")).toBeTruthy();
  const retry = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body));
  expect(retry).toMatchObject({ action: "label", label: "Flaky checks", expectedRevision: 2 });
  expect(retry.requestId).not.toBe(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).requestId);
});

const agents: DiagnosisAgent[] = [
  {
    promptRevisionId: "63400000-0000-4000-8000-0000000000a1",
    label: "Builder, prompt revision 2",
    isDefault: false,
  },
  {
    promptRevisionId: "63400000-0000-4000-8000-0000000000a2",
    label: "Reviewer, prompt revision 5",
    isDefault: true,
  },
];

const receipt = (status: string) =>
  Response.json(
    { diagnosis: { diagnosis_id: "63400000-0000-4000-8000-0000000000d1", status } },
    { status: 202 },
  );

it("requests a diagnosis with the default agent, retries with the same request ID and follows its status", async () => {
  const fetchMock = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce(receipt("queued"))
    .mockResolvedValueOnce(
      Response.json({
        diagnosis: { diagnosis_id: "63400000-0000-4000-8000-0000000000d1", status: "completed" },
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  render(
    <Actions agents={agents}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements?cohort=x" primary />
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements?cohort=x" />
      <DiagnosisProgress />
    </Actions>,
  );
  const [primary] = screen.getAllByRole("button", { name: "Request diagnosis" });
  fireEvent.click(primary!);
  const dialog = await screen.findByRole("dialog", { name: "Request a diagnosis" });
  expect(within(dialog).getByRole("combobox", { name: "Diagnosing agent" }).textContent).toContain(
    "Reviewer, prompt revision 5",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  expect(await within(dialog).findByRole("alert")).toHaveProperty(
    "textContent",
    "Could not confirm the diagnosis was requested. Retry with the same agent.",
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByText("Diagnosis queued. This page updates while it runs.");
  const [first, second] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init!.body)));
  expect(second).toEqual(first);
  expect(first).toEqual({
    requestId: expect.any(String),
    promptRevisionId: agents[1]!.promptRevisionId,
  });
  expect(fetchMock.mock.calls[0]![0]).toBe("/diagnoses-for-group");

  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000);
  });
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/diagnoses/63400000-0000-4000-8000-0000000000d1",
    expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }),
  );
  await within(dialog).findByText(
    "The diagnosis finished. Proposals drafted from it appear in Improvements.",
  );
  expect(within(dialog).getByRole("link", { name: "Improvements for this group" })).toBeTruthy();
  // Proposals drafted by the diagnosis show up once the server data reloads.
  expect(refresh).toHaveBeenCalledOnce();
  // Every request control now opens the result instead of asking again.
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getAllByRole("button", { name: "View diagnosis" })).toHaveLength(2);
  expect(screen.getByText(/The diagnosis finished/)).toBeTruthy();
});

it("names the missing piece when the diagnosis can't be requested", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { error: "The diagnosis requires current, scoped evidence and configuration." },
          { status: 422 },
        ),
      ),
  );
  const { unmount } = render(
    <Actions agents={agents}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "approved inference profile",
  );
  unmount();

  render(
    <Actions>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  expect(
    within(await screen.findByRole("dialog")).getByRole("link", { name: "Open agents" }),
  ).toHaveProperty("href", expect.stringContaining("/agents"));
});

it("offers a reload after a dismissal conflict once the dialog closes", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ error: "This group changed. Reload it before saving." }, { status: 409 }),
      ),
  );
  render(
    <Actions>
      <DismissGroupButton />
      <ReviewOutcome />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Dismiss group" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Dismiss group" }));
  await within(dialog).findByText("This group changed. Reload it before saving.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Reload group" }));
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps the diagnosis request ID after a server error", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: "Unexpected error." }, { status: 500 }))
    .mockResolvedValueOnce(receipt("queued"));
  vi.stubGlobal("fetch", fetchMock);
  render(
    <Actions agents={agents}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByRole("alert");
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByText("Diagnosis queued. This page updates while it runs.");
  const [first, second] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init!.body)));
  expect(second.requestId).toBe(first.requestId);
});

it("tells an unavailable agent list apart from a factory with no saved prompts", async () => {
  function dialogText(props: { agentsUnavailable?: boolean; agentsTruncated?: boolean }) {
    return (
      <OverlayProvider>
        <FailureGroupActions endpoint="/review" label={null} revision={1} split={null} {...props}>
          <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
        </FailureGroupActions>
      </OverlayProvider>
    );
  }
  const { unmount } = render(dialogText({ agentsUnavailable: true }));
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  expect(
    (await within(await screen.findByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("couldn’t be loaded");
  unmount();
  render(dialogText({ agentsTruncated: true }));
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  expect((await screen.findByRole("dialog")).textContent).toContain(
    "none of the first 50 agents by name has one",
  );
});

function abortable() {
  return vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation timed out.", "TimeoutError")),
        );
      }),
  );
}

it("gives up on a diagnosis request that doesn't answer and retries it with the same ID", async () => {
  let deadline!: AbortController;
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    deadline = new AbortController();
    return deadline.signal;
  });
  const hanging = abortable();
  const fetchMock = vi.fn((url: string, init?: RequestInit) =>
    fetchMock.mock.calls.length === 1 ? hanging(url, init) : Promise.resolve(receipt("queued")),
  );
  vi.stubGlobal("fetch", fetchMock);
  render(
    <Actions agents={agents}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true);
  act(() => deadline.abort());
  expect((await within(dialog).findByRole("alert")).textContent).toContain(
    "Retry with the same agent",
  );
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByText("Diagnosis queued. This page updates while it runs.");
  const [first, second] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init!.body)));
  expect(second.requestId).toBe(first.requestId);
  vi.restoreAllMocks();
});

it("times out a status read that never answers and keeps polling the same diagnosis", async () => {
  const deadlines: AbortController[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  const hanging = abortable();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(receipt("queued"))
    .mockImplementationOnce(hanging)
    .mockResolvedValueOnce(
      Response.json({
        diagnosis: { diagnosis_id: "63400000-0000-4000-8000-0000000000d1", status: "running" },
      }),
    );
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(
    <Actions agents={agents}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
      <DiagnosisProgress />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByText("Diagnosis queued. This page updates while it runs.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000);
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  // The read's own deadline passes; it counts as a failed read and the next tick retries.
  await act(async () => {
    deadlines.at(-1)!.abort();
    await vi.advanceTimersByTimeAsync(3_000);
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(fetchMock.mock.calls[2]![0]).toBe("/diagnoses/63400000-0000-4000-8000-0000000000d1");
  vi.restoreAllMocks();
});

it("keeps the agent choice valid when the offered agents change", async () => {
  const fetchMock = vi.fn().mockResolvedValue(receipt("queued"));
  vi.stubGlobal("fetch", fetchMock);
  const replaced: DiagnosisAgent[] = [
    {
      promptRevisionId: "63400000-0000-4000-8000-0000000000b1",
      label: "Builder, prompt revision 3",
      isDefault: true,
    },
  ];
  const view = (list: DiagnosisAgent[]) => (
    <Actions agents={list}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
    </Actions>
  );
  const { rerender } = render(view(agents));
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  await screen.findByRole("dialog");
  rerender(view(replaced));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole("combobox", { name: "Diagnosing agent" }).textContent).toContain(
    "Builder, prompt revision 3",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByText("Diagnosis queued. This page updates while it runs.");
  expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body)).promptRevisionId).toBe(
    replaced[0]!.promptRevisionId,
  );
});

it("keeps one read allowance per diagnosis across status changes", async () => {
  const status = (value: string) =>
    Response.json({
      diagnosis: { diagnosis_id: "63400000-0000-4000-8000-0000000000d1", status: value },
    });
  const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === "POST"
        ? receipt("queued")
        : status(fetchMock.mock.calls.length >= 60 ? "running" : "queued"),
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(
    <Actions agents={agents}>
      <DiagnosisButton agentsHref="/agents" improvementsHref="/improvements" />
      <DiagnosisProgress />
    </Actions>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Request diagnosis" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Request diagnosis" }));
  await within(dialog).findByText("Diagnosis queued. This page updates while it runs.");
  for (let tick = 0; tick < 70; tick += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
  }
  // One request and 60 reads; the change to running on read 59 doesn't reset the allowance.
  expect(fetchMock).toHaveBeenCalledTimes(61);
});
