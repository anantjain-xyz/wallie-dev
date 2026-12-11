// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { WorkspaceProfileSection } from "@/features/settings/workspace-profile-section";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  refresh.mockReset();
  vi.unstubAllGlobals();
});

it("stages a saved photo removal until the profile is saved across workspaces", async () => {
  const user = userEvent.setup();
  const fetchMock = vi
    .fn()
    .mockResolvedValue(Response.json({ profile: { fullName: "Riley Park", avatarUrl: null } }));
  vi.stubGlobal("fetch", fetchMock);
  render(
    <OverlayProvider>
      <WorkspaceProfileSection
        initialProfile={{ fullName: "Riley Park", avatarUrl: "https://example.test/fixture.webp" }}
      />
    </OverlayProvider>,
  );
  expect(screen.queryByText("Changes apply across all your workspaces.")).not.toBeInTheDocument();

  const edit = screen.getByRole("button", { name: "Edit profile" });
  await user.click(edit);
  const dialog = screen.getByRole("dialog", { name: "Edit profile" });
  expect(dialog).toHaveAccessibleDescription(
    "Your name and photo are shown on member lists in every workspace you belong to.",
  );
  expect(screen.queryByText("Photo will be removed when you save.")).not.toBeInTheDocument();
  expect(within(dialog).getByText("PNG, JPEG, or WebP. Up to 2 MB.")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Remove photo" }));
  expect(within(dialog).getByRole("status")).toHaveTextContent(
    "Photo will be removed when you save.",
  );
  expect(within(dialog).getByRole("button", { name: "Add photo" })).toHaveFocus();
  expect(fetchMock).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(edit).toHaveFocus());
  expect(fetchMock).not.toHaveBeenCalled();
  await user.click(edit);
  const reopened = screen.getByRole("dialog", { name: "Edit profile" });
  expect(within(reopened).getByRole("button", { name: "Change photo" })).toBeVisible();
  await user.click(within(reopened).getByRole("button", { name: "Remove photo" }));
  await user.click(within(reopened).getByRole("button", { name: "Save profile" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(fetchMock).toHaveBeenCalledOnce();
  const [endpoint, init] = fetchMock.mock.calls[0]!;
  expect(endpoint).toBe("/api/profile");
  expect(init.method).toBe("PATCH");
  expect(init.body.get("avatarAction")).toBe("remove");
  expect(screen.getByText("Profile saved across all your workspaces.")).toBeVisible();
});
