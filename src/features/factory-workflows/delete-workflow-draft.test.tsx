// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { DeleteWorkflowDraftButton } from "./delete-workflow-draft";

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  refresh.mockReset();
});

it("deletes an unpublished workflow and refreshes the directory", async () => {
  const endpoint = "/api/workspaces/workspace/factories/factory/workflows/workflow";
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) => {
    expect(JSON.parse(String(options?.body))).toMatchObject({ action: "delete" });
    expect(String(options?.body)).toContain("requestId");
    return Response.json(
      {
        ok: true,
        action: "delete",
        receipt: {
          workflowId: "65540000-0000-4000-8000-000000000003",
          discarded: true,
        },
      },
      { status: 200 },
    );
  });
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(
    <OverlayProvider>
      <DeleteWorkflowDraftButton displayName="Product delivery workflow" endpoint={endpoint} />
    </OverlayProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Delete draft: Product delivery workflow" }));
  const confirm = screen.getByRole("button", { name: "Delete draft" });
  // Like every other confirmation that takes something away.
  expect(confirm).toHaveClass("ui-button-danger");
  await user.click(confirm);

  expect(fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "POST" }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
});

it("leaves the directory when the discard RPC says the workflow is already gone", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ error: "Workflow is unavailable." }, { status: 404 }),
  );
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(
    <OverlayProvider>
      <DeleteWorkflowDraftButton
        displayName="Product delivery workflow"
        doneHref="/w/acme/workflows?factory=factory"
        endpoint="/api/workflows/workflow"
      />
    </OverlayProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Delete draft: Product delivery workflow" }));
  await user.click(screen.getByRole("button", { name: "Delete draft" }));

  expect(push).toHaveBeenCalledWith("/w/acme/workflows?factory=factory");
});

it("keeps the dialog open when factory access fails before discard", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ error: "Factory not found." }, { status: 404 }),
  );
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(
    <OverlayProvider>
      <DeleteWorkflowDraftButton
        displayName="Product delivery workflow"
        doneHref="/w/acme/workflows?factory=factory"
        endpoint="/api/workflows/workflow"
      />
    </OverlayProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Delete draft: Product delivery workflow" }));
  await user.click(screen.getByRole("button", { name: "Delete draft" }));

  expect(await screen.findByText("Couldn’t delete this workflow. Try again.")).toBeInTheDocument();
  expect(push).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
