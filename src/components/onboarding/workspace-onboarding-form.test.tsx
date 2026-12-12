// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceOnboardingForm } from "./workspace-onboarding-form";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("password managers", () => {
  it("asks password managers to skip the workspace name and address", () => {
    render(<WorkspaceOnboardingForm />);
    fireEvent.click(screen.getByRole("button", { name: "Edit address" }));

    for (const input of [
      screen.getByRole("textbox", { name: "Workspace name" }),
      screen.getByRole("textbox", { name: "Custom address" }),
    ]) {
      expect(input).toHaveAttribute("autocomplete", "off");
      expect(input).toHaveAttribute("data-1p-ignore", "");
      expect(input).toHaveAttribute("data-lpignore", "true");
      expect(input).toHaveAttribute("data-bwignore", "");
      expect(input).toHaveAttribute("data-form-type", "other");
    }
  });
});

describe("workspace address", () => {
  it("previews the derived route and leaves allocation and collision handling to the server", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          redirectTo: "/w/northwind-studio-1/onboarding",
          workspace: { slug: "northwind-studio-1" },
        },
        { status: 201 },
      ),
    );
    render(<WorkspaceOnboardingForm />);
    fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
      target: { value: "Northwind Studio!" },
    });
    expect(screen.getByText("/w/northwind-studio")).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit address" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("textbox", { name: "Custom address" })).not.toBeInTheDocument();

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" })),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "Northwind Studio!", slug: "" }),
      }),
    );
    expect(router.replace).toHaveBeenCalledWith("/w/northwind-studio-1/onboarding");
  });

  it("focuses address errors, keeps a rejected custom address, and lets the user reset it", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "internal response detail" }, { status: 400 }),
    );
    render(<WorkspaceOnboardingForm />);
    const name = screen.getByRole("textbox", { name: "Workspace name" });
    fireEvent.change(name, { target: { value: "Northwind Studio" } });
    fireEvent.click(screen.getByRole("button", { name: "Edit address" }));

    const slug = screen.getByRole("textbox", { name: "Custom address" });
    expect(slug).toHaveFocus();
    fireEvent.change(slug, { target: { value: "Wrong Address" } });
    const submit = screen.getByRole("button", { name: "Create workspace" });
    fireEvent.click(submit);
    expect(slug).toHaveFocus();
    expect(slug).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Use lowercase letters");
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(slug, { target: { value: "studio-team" } });
    expect(screen.getByText("/w/studio-team")).toBeVisible();
    await act(async () => fireEvent.click(submit));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspaces",
      expect.objectContaining({
        body: JSON.stringify({ name: "Northwind Studio", slug: "studio-team" }),
      }),
    );
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t create the workspace. Try again.",
    );
    expect(name).toHaveValue("Northwind Studio");
    expect(slug).toHaveValue("studio-team");
    expect(submit).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Use suggested address" }));
    expect(screen.queryByRole("textbox", { name: "Custom address" })).not.toBeInTheDocument();
    expect(screen.getByText("/w/northwind-studio")).toBeVisible();
  });

  it.each([
    ["lost response", () => Promise.reject(new Error("private network detail"))],
    [
      "server error",
      () => Promise.resolve(Response.json({ error: "private database detail" }, { status: 500 })),
    ],
    [
      "incomplete receipt",
      () =>
        Promise.resolve(Response.json({ redirectTo: "/w/mosslight/onboarding" }, { status: 201 })),
    ],
    [
      "mismatched receipt",
      () =>
        Promise.resolve(
          Response.json(
            { redirectTo: "/w/other/onboarding", workspace: { slug: "mosslight" } },
            { status: 201 },
          ),
        ),
    ],
  ])(
    "asks the user to check Wallie home before another create after a %s",
    async (_label, respond) => {
      fetchMock.mockImplementationOnce(respond);
      const { container } = render(<WorkspaceOnboardingForm />);
      const name = screen.getByRole("textbox", { name: "Workspace name" });
      fireEvent.change(name, { target: { value: "Mosslight" } });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Create workspace" })),
      );

      expect(screen.getByRole("alert")).toHaveTextContent(
        "We couldn’t confirm whether your workspace was created. Check Wallie home before trying again.",
      );
      expect(screen.getByRole("alert")).toHaveFocus();
      expect(screen.getByRole("link", { name: "Check Wallie home" })).toHaveAttribute("href", "/");
      expect(screen.queryByRole("button", { name: "Create workspace" })).not.toBeInTheDocument();
      expect(name).toHaveValue("Mosslight");
      fireEvent.submit(container.querySelector("form")!);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(router.replace).not.toHaveBeenCalled();
    },
  );

  it("keeps the creation continuation when sign-in is required", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    render(<WorkspaceOnboardingForm />);
    const name = screen.getByRole("textbox", { name: "Workspace name" });
    fireEvent.change(name, { target: { value: "Mosslight" } });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" })),
    );
    expect(router.replace).toHaveBeenCalledWith("/login?next=%2Fonboarding%2Fworkspace");
  });
});
