// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { automationAdmissionControlSchema } from "@/lib/factory-automations/admission-control-contracts";

import { AutomationAdmissionPanel } from "./automation-admission-panel";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const enabled = automationAdmissionControlSchema.parse({
  automationId: "66410000-0000-4000-8000-000000000406",
  generation: 1,
  maxConcurrentSessions: 1,
  paused: false,
});
const paused = { ...enabled, generation: 2, paused: true };

function panel(initial: typeof enabled | null) {
  return (
    <AutomationAdmissionPanel activeRevision initial={initial} endpoint="/admission-control" />
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("identifies the live revision and explains the scheduled consequence next to Resume", () => {
  render(
    <AutomationAdmissionPanel
      activeRevision
      initial={paused}
      endpoint="/admission-control"
      publishedRevision={2}
      scheduleTimeZone="Etc/UTC"
      catchUp={{ through: "2030-01-07T10:00:00Z", occurrenceAt: "2030-01-07T09:00:00Z" }}
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(/^Published revision 2 Paused$/);
  expect(screen.getByRole("button", { name: "Resume new sessions" })).toBeEnabled();
  expect(
    screen.getByText("Pending events may be checked again. No session is guaranteed to start."),
  ).toBeVisible();
  expect(screen.getByText(/resuming would queue one missed event/)).toHaveTextContent("9:00 AM");
});

it("displays recovered control and later changes from the server for the same automation", () => {
  const { rerender } = render(panel(null));
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load automation status");

  rerender(panel(enabled));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Pause new sessions" })).toBeEnabled();

  rerender(panel(paused));
  expect(screen.getByRole("status")).toHaveTextContent("Paused");
  expect(screen.getByRole("button", { name: "Resume new sessions" })).toBeEnabled();
});

it("retains the confirmed control and conflict feedback while the server refreshes", async () => {
  const latest = { ...enabled, generation: 3, maxConcurrentSessions: 2 };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ control: paused }))
    .mockResolvedValueOnce(Response.json({ control: { ...latest, generation: 4, paused: true } }));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(panel(enabled));

  await userEvent.click(screen.getByRole("button", { name: "Pause new sessions" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The automation changed");
  expect(screen.getByRole("button", { name: "Resume new sessions" })).toBeEnabled();

  rerender(panel({ ...enabled }));
  expect(screen.getByRole("status")).toHaveTextContent("Paused");
  rerender(panel(paused));
  expect(screen.getByRole("alert")).toHaveTextContent("The automation changed");

  rerender(panel(latest));
  expect(screen.getByRole("status")).toHaveTextContent("Enabled");
  rerender(panel(null));
  expect(screen.getByRole("status")).toHaveTextContent("Enabled");
  rerender(panel(enabled));
  expect(screen.getByRole("status")).toHaveTextContent("Enabled");

  await userEvent.click(screen.getByRole("button", { name: "Pause new sessions" }));
  await screen.findByRole("button", { name: "Resume new sessions" });
  expect(fetch).toHaveBeenLastCalledWith(
    "/admission-control",
    expect.objectContaining({
      body: JSON.stringify({ expectedGeneration: 3, paused: true, maxConcurrentSessions: 2 }),
    }),
  );
});

it("keeps newer server status when an older command response comes back later", async () => {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(pending.promise));
  const { rerender } = render(panel(enabled));

  await userEvent.click(screen.getByRole("button", { name: "Pause new sessions" }));
  rerender(panel({ ...enabled, generation: 3 }));
  await act(async () => pending.resolve(Response.json({ control: paused })));
  rerender(panel(null));

  expect(screen.getByRole("status")).toHaveTextContent("Enabled");
  expect(screen.getByRole("button", { name: "Pause new sessions" })).toBeEnabled();
});

it("offers Pause and Resume without waiting for schedule evidence", async () => {
  type Evidence = Awaited<NonNullable<Parameters<typeof AutomationAdmissionPanel>[0]["schedule"]>>;
  let resolve: (value: Evidence) => void = () => undefined;
  const schedule = new Promise<Evidence>((done) => {
    resolve = done;
  });
  const props = {
    activeRevision: true,
    endpoint: "/admission-control",
    publishedRevision: 2,
    schedule,
    scheduleTimeZone: "Etc/UTC",
  };
  render(<AutomationAdmissionPanel {...props} initial={enabled} />);
  expect(screen.getByRole("button", { name: "Pause new sessions" })).toBeEnabled();
  cleanup();

  render(<AutomationAdmissionPanel {...props} initial={paused} />);
  expect(screen.getByRole("button", { name: "Resume new sessions" })).toBeEnabled();
  expect(screen.getByText("Resuming can queue one missed event from the schedule.")).toBeVisible();

  await act(async () => {
    resolve({
      asOf: "2030-01-07T10:00:00Z",
      current: true,
      archived: false,
      paused: true,
      available: true,
      next: [],
      catchUp: { through: "2030-01-07T10:00:00Z", occurrenceAt: "2030-01-07T09:00:00Z" },
      lastResume: { through: "2030-01-06T10:00:00Z", occurrenceAt: null },
    });
    await schedule;
  });
  expect(await screen.findByText(/resuming would queue one missed event/)).toHaveTextContent(
    "9:00 AM",
  );
  expect(screen.getByText(/Last resumed .* No missed event was queued\./)).toBeVisible();
});

it("drops schedule evidence from before a refresh", async () => {
  type Evidence = Awaited<NonNullable<Parameters<typeof AutomationAdmissionPanel>[0]["schedule"]>>;
  const loaded: Evidence = {
    asOf: "2030-01-07T10:00:00Z",
    current: true,
    archived: false,
    paused: true,
    available: true,
    next: [],
    catchUp: { through: "2030-01-07T10:00:00Z", occurrenceAt: "2030-01-07T09:00:00Z" },
    lastResume: { through: "2030-01-06T10:00:00Z", occurrenceAt: null },
  };
  const props = {
    activeRevision: true,
    endpoint: "/admission-control",
    initial: paused,
    publishedRevision: 2,
    scheduleTimeZone: "Etc/UTC",
  };
  const first = Promise.resolve(loaded);
  const { rerender } = render(<AutomationAdmissionPanel {...props} schedule={first} />);
  expect(await screen.findByText(/resuming would queue one missed event/)).toBeVisible();
  expect(screen.getByText(/Last resumed/)).toBeVisible();

  // The refreshed page couldn't read the schedule: the earlier result must not stand in for it.
  const second = Promise.resolve({ ...loaded, available: false } as Evidence);
  rerender(<AutomationAdmissionPanel {...props} schedule={second} />);
  await act(async () => {
    await second;
  });
  expect(screen.getByText("Resuming can queue one missed event from the schedule.")).toBeVisible();
  expect(screen.queryByText(/Last resumed/)).not.toBeInTheDocument();
});
