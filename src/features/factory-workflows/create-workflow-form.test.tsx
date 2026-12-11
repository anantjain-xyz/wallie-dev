// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { CreateWorkflowDialog } from "./create-workflow-form";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

it("shows the saved workflow and a scoped editor link if navigation has not completed", async () => {
  const endpoint = "/api/workspaces/workspace/factories/factory/workflows";
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) =>
    Response.json({ workflow: JSON.parse(String(options?.body)) }, { status: 201 }),
  );
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(
    <OverlayProvider>
      <CreateWorkflowDialog
        endpoint={endpoint}
        factoryId="factory"
        factoryName="Release factory"
        workspaceSlug="release"
        prerequisites={{ state: "no-definition" }}
      />
    </OverlayProvider>,
  );
  const trigger = screen.getByRole("button", { name: "New workflow" });
  await user.click(trigger);
  await user.type(screen.getByRole("textbox", { name: "Workflow name" }), "Release review");
  await user.click(screen.getByRole("button", { name: "Create workflow" }));

  const confirmation = await screen.findByRole("dialog", { name: "Workflow created" });
  const [url, request] = fetch.mock.calls[0]!;
  const { workflowId } = JSON.parse(String(request?.body)) as { workflowId: string };
  const href = `/w/release/workflows/${workflowId}?factory=factory`;
  expect(url).toBe(endpoint);
  expect(push).toHaveBeenCalledExactlyOnceWith(href);
  expect(within(confirmation).getByRole("status")).toHaveTextContent(
    "This workflow isn’t published.",
  );
  expect(within(confirmation).getByRole("link", { name: "Open editor" })).toHaveAttribute(
    "href",
    href,
  );
  expect(within(confirmation).queryByRole("button", { name: /creat/i })).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("textbox", { name: "Workflow name" })).toHaveValue("");
});

it("lists every starting point in the dialog and sends the chosen template", async () => {
  const endpoint = "/api/workspaces/workspace/factories/factory/workflows";
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) =>
    Response.json({ workflow: JSON.parse(String(options?.body)) }, { status: 201 }),
  );
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(
    <OverlayProvider>
      <CreateWorkflowDialog
        endpoint={endpoint}
        factoryId="factory"
        factoryName="Release factory"
        workspaceSlug="release"
        primary
        prerequisites={{
          state: "configured",
          canDraftProductScope: true,
          hasRequiredEvidence: true,
        }}
      />
    </OverlayProvider>,
  );
  const trigger = screen.getByRole("button", { name: "New workflow" });
  expect(trigger).toHaveClass("ui-button-primary");
  await user.click(trigger);
  const start = screen.getByRole("group", { name: "Start from" });
  expect(
    within(start)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(["product-delivery", "scoped-fix", "incident-analysis", ""]);
  expect(within(start).getByRole("radio", { name: /Blank workflow/ })).toBeChecked();
  expect(within(start).getByText(/Route an existing analysis/)).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Workflow name" }), "Hotfix lane");
  await user.click(within(start).getByRole("radio", { name: /Scoped fix/ }));
  await user.click(screen.getByRole("button", { name: "Create workflow" }));
  await screen.findByRole("dialog", { name: "Workflow created" });
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    displayName: "Hotfix lane",
    template: { id: "scoped-fix", version: 1 },
  });
});
