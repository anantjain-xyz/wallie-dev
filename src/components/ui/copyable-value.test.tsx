// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { CopyableValue } from "@/components/ui/copyable-value";
import { PortalRootProvider } from "@/components/ui/portal-root";

const value = "wallie/build-12345678-1234-1234-1234-123456789012-attempt-2";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function stubClipboard(clipboard?: { writeText: (value: string) => Promise<void> }) {
  vi.spyOn(window, "navigator", "get").mockReturnValue(
    Object.create(navigator, { clipboard: { value: clipboard } }),
  );
}

it("copies the whole value and resets feedback without changing the button name", async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  stubClipboard({ writeText });
  render(<CopyableValue label="Branch" value={value} truncate="middle" />);
  const name = "Copy branch: wallie/build-123456…12-attempt-2";
  const button = screen.getByRole("button", { name });
  expect(button).toHaveAttribute("type", "button");
  expect(button).toHaveTextContent("wallie/build-123456…12-attempt-2");
  const status = screen.getByRole("status");
  expect(status).toBeEmptyDOMElement();
  await act(async () => fireEvent.click(button));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(value);
  expect(status).toHaveTextContent("Branch copied.");
  expect(button.querySelector("svg")).toHaveClass("text-success");
  expect(button).toHaveAccessibleName(name);
  act(() => vi.advanceTimersByTime(1800));
  expect(status).toBeEmptyDOMElement();
  expect(button.querySelector("svg")).not.toHaveClass("text-success");
});

it("renders a working tooltip trigger with just the portal root, such as in an embedded dialog", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  stubClipboard({ writeText });
  render(<CopyableValue label="Branch" value={value} />, { wrapper: PortalRootProvider });
  const button = screen.getByRole("button", { name: `Copy branch: ${value}` });
  expect(button).toHaveAttribute("data-state", "closed");
  await act(async () => fireEvent.click(button));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(value);
});

it("supports Tab and Enter/Space on a short display value without submitting a parent form", async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  const submit = vi.fn();
  render(
    <form onSubmit={submit}>
      <CopyableValue label="Head SHA" displayValue="abc1234" value="abc123456789000" />
    </form>,
  );
  await user.tab();
  expect(screen.getByRole("button", { name: "Copy head SHA: abc1234" })).toHaveFocus();
  await user.keyboard("{Enter}");
  await user.keyboard(" ");
  expect(writeText.mock.calls).toEqual([["abc123456789000"], ["abc123456789000"]]);
  expect(submit).not.toHaveBeenCalled();
});

it.each(["missing", "rejected"])(
  "offers a keyboard-selectable fallback when clipboard access is %s",
  async (failure) => {
    const user = userEvent.setup();
    stubClipboard(
      failure === "rejected"
        ? { writeText: vi.fn().mockRejectedValue(new Error("Denied")) }
        : undefined,
    );
    render(<CopyableValue label="Branch" value={value} displayValue="wallie/build…" />);
    await user.click(screen.getByRole("button", { name: "Copy branch: wallie/build…" }));
    expect(screen.getByRole("status")).toHaveTextContent("Couldn’t copy branch.");
    await user.tab();
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Branch for manual copy" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue(value);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(value.length);
  },
);

it("deduplicates pending writes and schedules no feedback after unmount", async () => {
  vi.useFakeTimers();
  const clipboard = Promise.withResolvers<void>();
  const writeText = vi.fn().mockReturnValue(clipboard.promise);
  stubClipboard({ writeText });
  const { unmount } = render(<CopyableValue label="Branch" value={value} />);
  const button = screen.getByRole("button", { name: /^Copy branch:/ });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(value);
  unmount();
  await act(async () => clipboard.resolve());
  expect(vi.getTimerCount()).toBe(0);
});
