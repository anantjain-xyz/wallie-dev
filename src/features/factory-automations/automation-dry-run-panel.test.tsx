// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { AutomationDryRunPanel } from "./automation-dry-run-panel";

const automationId = "65900000-0000-4000-8000-000000000001";
const revisionId = "65900000-0000-4000-8000-000000000002";
const repositoryId = "65900000-0000-4000-8000-000000000003";
const budgetPayerMemberId = "65900000-0000-4000-8000-000000000004";
const executionPolicyRevisionId = "65900000-0000-4000-8000-000000000005";
const endpoint = "/api/automation/dry-run";
const event = { kind: "pull-request", repositoryId, action: "merged", baseBranch: "main" } as const;
const matched = {
  automationId,
  revisionId,
  matched: true,
  checks: [
    { field: "repositoryId", actual: repositoryId, expected: [repositoryId], passed: true },
    { field: "baseBranch", actual: "main", expected: ["main"], passed: true },
  ],
  budgetPayerMemberId,
  names: { budgetPayer: "Avery Chen", executionPolicyRevision: 3 },
  assignment: {
    status: "eligible",
    agentName: "Release reviewer",
    workflowName: null,
    executionPolicyRevisionId,
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("posts the exact revision and removes the prior decision when the event changes", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(matched));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(
    <AutomationDryRunPanel
      automationId={automationId}
      revisionId={revisionId}
      revisionLabel="Revision 1"
      endpoint={endpoint}
      defaults={event}
      repositories={[{ id: repositoryId, name: "example/app" }]}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Test sample event" }));
  const decision = await screen.findByRole("region", { name: "Dry run results" });
  expect(within(decision).getByRole("heading", { name: "Event matches" })).toBeVisible();
  expect(within(decision).getByText("Release reviewer")).toBeVisible();
  expect(within(decision).getByText("Actual example/app. Expected example/app.")).toBeVisible();
  expect(within(decision).getByText("Avery Chen")).toBeVisible();
  expect(within(decision).getByText("Workspace execution policy · Revision 3")).toBeVisible();
  expect(screen.getByText("Tested against Revision 1")).toBeVisible();
  expect(within(decision).getByText("Target eligible")).toBeVisible();
  expect(within(decision).getAllByText("Match")[0].closest(".ui-status")).toHaveAttribute(
    "data-status",
    "complete",
  );
  expect(screen.getByRole("button", { name: "Test sample event" })).not.toHaveClass(
    "ui-button-primary",
  );
  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe(endpoint);
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({ revisionId, event });

  const branch = screen.getByLabelText("Base branch");
  await user.clear(branch);
  await user.type(branch, "other-branch");
  expect(screen.queryByRole("region", { name: "Dry run results" })).not.toBeInTheDocument();
  fetch.mockResolvedValueOnce(
    Response.json({
      ...matched,
      matched: false,
      checks: [{ field: "baseBranch", actual: "other-branch", expected: ["main"], passed: false }],
    }),
  );
  await user.click(screen.getByRole("button", { name: "Test sample event" }));
  expect(await screen.findByRole("heading", { name: "Event does not match" })).toBeVisible();
  expect(screen.getByText("Actual other-branch. Expected main.")).toBeVisible();
});

it("shows the known reason a matching event cannot use the assignment", async () => {
  const message = "Check the assigned service principal, sessions:create grant, and budget payer.";
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        ...matched,
        assignment: { status: "denied", reason: "invalid_assignment", message },
      }),
    ),
  );
  render(
    <AutomationDryRunPanel
      automationId={automationId}
      revisionId={revisionId}
      revisionLabel="Revision 1"
      endpoint={endpoint}
      defaults={event}
    />,
  );

  await userEvent.setup().click(screen.getByRole("button", { name: "Test sample event" }));
  expect(await screen.findByRole("heading", { name: "Event matches" })).toBeVisible();
  expect(
    screen.getByText(/Target unavailable.*Create sessions \(sessions:create\) permission/),
  ).toBeVisible();
});

it("explains an invalid scheduled time before sending a preview request", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <AutomationDryRunPanel
      automationId={automationId}
      revisionId={revisionId}
      revisionLabel="Revision 1"
      endpoint={endpoint}
      defaults={{ kind: "schedule", scheduledFor: "2030-01-07T09:00:00" }}
    />,
  );

  await userEvent.setup().click(screen.getByRole("button", { name: "Check target eligibility" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Enter an ISO timestamp with seconds and a time zone",
  );
  expect(screen.getByLabelText("Sample time (ISO 8601)")).toHaveFocus();
  expect(fetch).not.toHaveBeenCalled();
});

it("reports schedule eligibility without claiming the sample matched the cron", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json(matched));
  vi.stubGlobal("fetch", fetch);
  const event = { kind: "schedule", scheduledFor: "2030-01-07T09:00:00.000Z" } as const;
  render(
    <AutomationDryRunPanel
      automationId={automationId}
      revisionId={revisionId}
      revisionLabel="Revision 1"
      endpoint={endpoint}
      defaults={event}
    />,
  );
  expect(screen.getByLabelText("Sample time (ISO 8601)")).toHaveValue(event.scheduledFor);
  await userEvent.setup().click(screen.getByRole("button", { name: "Check target eligibility" }));
  expect(await screen.findByRole("heading", { name: "Target eligible" })).toBeVisible();
  expect(screen.queryByText("Event matches")).not.toBeInTheDocument();
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ revisionId, event });
});
