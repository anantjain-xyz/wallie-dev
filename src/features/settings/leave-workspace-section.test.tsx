// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { DangerZoneSection } from "@/features/settings/danger-zone-section";
import { LeaveWorkspaceSection } from "@/features/settings/leave-workspace-section";

const workspaceId = "00000000-0000-4000-8000-000000000001";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function leaveSection(isOwner: boolean) {
  return render(
    <OverlayProvider>
      <LeaveWorkspaceSection
        isOwner={isOwner}
        workspaceId={workspaceId}
        workspaceName="Acme"
        workspaceSlug="acme"
      />
    </OverlayProvider>,
  );
}

describe("LeaveWorkspaceSection", () => {
  it("leaves the workspace after confirmation and follows the server's redirect", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ redirectTo: "/onboarding/workspace" }));
    leaveSection(false);

    expect(screen.getByRole("heading", { name: "Leave workspace" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Leave workspace" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave Acme?" });
    await user.click(
      Array.from(dialog.querySelectorAll("button")).find(
        (button) => button.textContent === "Leave workspace",
      )!,
    );

    expect(request).toHaveBeenCalledWith(`/api/workspaces/${workspaceId}/leave`, {
      method: "POST",
    });
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/onboarding/workspace"));
  });

  it("keeps the dialog open with the owner notice when the server refuses", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 403 }));
    leaveSection(false);

    await user.click(screen.getByRole("button", { name: "Leave workspace" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave Acme?" });
    await user.click(
      Array.from(dialog.querySelectorAll("button")).find(
        (button) => button.textContent === "Leave workspace",
      )!,
    );

    expect(await screen.findByText("The workspace owner can’t leave the workspace.")).toBeVisible();
    expect(screen.getByRole("alertdialog", { name: "Leave Acme?" })).toBeVisible();
  });

  it("tells the owner they cannot leave and links to deleting the workspace", () => {
    leaveSection(true);

    expect(screen.queryByRole("button", { name: "Leave workspace" })).toBeNull();
    expect(screen.getByText(/so you can’t leave it/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Workspace → General" })).toHaveAttribute(
      "href",
      "/w/acme/workspace#danger-zone",
    );
  });
});

describe("DangerZoneSection", () => {
  it("points everyone but the owner to Settings → Leave workspace", () => {
    render(
      <OverlayProvider>
        <DangerZoneSection
          canDelete={false}
          workspaceId={workspaceId}
          workspaceName="Acme"
          workspaceSlug="acme"
        />
      </OverlayProvider>,
    );

    expect(screen.getByRole("heading", { name: "Danger zone" })).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: "Settings → Leave workspace" })).toHaveAttribute(
      "href",
      "/w/acme/settings#leave-workspace",
    );
  });
});
