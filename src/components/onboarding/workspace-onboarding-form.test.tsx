// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceOnboardingForm } from "./workspace-onboarding-form";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderForm() {
  return render(<WorkspaceOnboardingForm appHost="wallie.dev" />);
}

function typeName(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Workspace name" }), {
    target: { value },
  });
}

async function settlePreview() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

function previewCalls() {
  return fetchMock.mock.calls.filter(([url]) =>
    String(url).startsWith("/api/workspaces/slug-preview"),
  );
}

describe("password managers", () => {
  it("asks password managers to skip the workspace name and address", () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Change address" }));

    for (const input of [
      screen.getByRole("textbox", { name: "Workspace name" }),
      screen.getByRole("textbox", { name: "Address" }),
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
  it("previews the derived address and leaves allocation to the server", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          redirectTo: "/w/northwind-studio-1/onboarding",
          workspace: { slug: "northwind-studio-1" },
        },
        { status: 201 },
      ),
    );
    renderForm();
    typeName("Northwind Studio!");
    expect(screen.getByText("wallie.dev/w/northwind-studio")).toBeVisible();
    expect(screen.getByRole("button", { name: "Change address" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Address" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Use lowercase letters/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Wallie adds a number/)).not.toBeInTheDocument();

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
    renderForm();
    const name = screen.getByRole("textbox", { name: "Workspace name" });
    fireEvent.change(name, { target: { value: "Northwind Studio" } });
    fireEvent.click(screen.getByRole("button", { name: "Change address" }));

    const slug = screen.getByRole("textbox", { name: "Address" });
    expect(slug).toHaveFocus();
    expect(slug).toHaveValue("northwind-studio");
    expect(screen.getByText("wallie.dev/w/")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Match name" })).not.toBeInTheDocument();
    fireEvent.change(slug, { target: { value: "Wrong Address" } });
    const submit = screen.getByRole("button", { name: "Create workspace" });
    fireEvent.click(submit);
    expect(slug).toHaveFocus();
    expect(slug).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Use lowercase letters");
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(slug, { target: { value: "studio-team" } });
    expect(screen.queryByText(/Use lowercase letters/)).not.toBeInTheDocument();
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

    fireEvent.click(screen.getByRole("button", { name: "Match name" }));
    expect(slug).toHaveValue("northwind-studio");
    expect(slug).toHaveFocus();
    fireEvent.change(name, { target: { value: "Northwind Labs" } });
    expect(slug).toHaveValue("northwind-labs");
  });

  it("shows the address the server would allocate when the derived one is taken", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ requested: "wallie", resolved: "wallie-1" }));
    renderForm();
    typeName("Wal");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    typeName("Wallie");
    expect(previewCalls()).toHaveLength(0);
    await settlePreview();

    expect(previewCalls()).toHaveLength(1);
    expect(previewCalls()[0][0]).toBe("/api/workspaces/slug-preview?slug=wallie");
    expect(screen.getByText("wallie.dev/w/wallie-1")).toBeVisible();
    const status = screen.getByText("wallie.dev/w/wallie is taken.");
    expect(status.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");

    fireEvent.click(screen.getByRole("button", { name: "Change address" }));
    expect(screen.getByRole("textbox", { name: "Address" })).toHaveValue("wallie");
    expect(
      screen.getByText(
        "wallie.dev/w/wallie is taken, so this workspace gets wallie.dev/w/wallie-1.",
      ),
    ).toBeVisible();
  });

  it("ignores a preview for an address the user has already changed", async () => {
    let resolveFirst: (response: Response) => void = () => undefined;
    fetchMock
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(Response.json({ requested: "mosslight", resolved: "mosslight" }));
    renderForm();
    typeName("Wallie");
    await settlePreview();
    const firstSignal = previewCalls()[0][1]?.signal;

    typeName("Mosslight");
    expect(firstSignal?.aborted).toBe(true);
    await act(async () => {
      resolveFirst(Response.json({ requested: "wallie", resolved: "wallie-1" }));
    });
    expect(screen.getByText("wallie.dev/w/mosslight")).toBeVisible();
    await settlePreview();
    expect(screen.getByText("wallie.dev/w/mosslight")).toBeVisible();
    expect(screen.queryByText(/is taken/)).not.toBeInTheDocument();
  });

  it.each([
    ["a failed request", () => Promise.reject(new Error("offline"))],
    ["an error response", () => Promise.resolve(new Response(null, { status: 401 }))],
    ["a malformed response", () => Promise.resolve(Response.json({ resolved: "Not A Slug" }))],
  ])("falls back to the local address silently after %s", async (_label, respond) => {
    fetchMock.mockImplementationOnce(respond);
    renderForm();
    typeName("Wallie");
    await settlePreview();

    expect(previewCalls()).toHaveLength(1);
    expect(screen.getByText("wallie.dev/w/wallie")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not preview an empty name or an invalid custom address", async () => {
    renderForm();
    await settlePreview();
    fireEvent.click(screen.getByRole("button", { name: "Change address" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Address" }), {
      target: { value: "Not valid" },
    });
    await settlePreview();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets the user retry when the address is taken during creation", async () => {
    fetchMock.mockImplementation(async (url) =>
      String(url).startsWith("/api/workspaces/slug-preview")
        ? Response.json({ requested: "wallie", resolved: "wallie-2" })
        : Response.json({ error: "taken" }, { status: 409 }),
    );
    renderForm();
    typeName("Wallie");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" })),
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "That address was just taken. Try again or choose another address.",
    );
    expect(screen.getByRole("button", { name: "Create workspace" })).toBeEnabled();
    await settlePreview();
    expect(screen.getByText("wallie.dev/w/wallie-2")).toBeVisible();
    expect(router.replace).not.toHaveBeenCalled();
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
      const { container } = renderForm();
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
    renderForm();
    const name = screen.getByRole("textbox", { name: "Workspace name" });
    fireEvent.change(name, { target: { value: "Mosslight" } });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Create workspace" })),
    );
    expect(router.replace).toHaveBeenCalledWith("/login?next=%2Fonboarding%2Fworkspace");
  });
});
