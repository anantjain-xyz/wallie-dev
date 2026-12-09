// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { Wallie } from "@/components/shared/wallie";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("follows a mood change with its resting pose while reduced motion holds the rig still", () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
  const markup = (mood: "idle" | "sleeping") => {
    const { container, unmount } = render(<Wallie mood={mood} />);
    const html = container.querySelector("svg")!.innerHTML.replace(/id="[^"]*"|url\(#[^)]*\)/g, "");
    unmount();
    return html;
  };
  const sleeping = markup("sleeping");
  expect(markup("idle")).not.toBe(sleeping);

  const { container, rerender } = render(<Wallie mood="idle" />);
  rerender(<Wallie mood="sleeping" />);
  expect(container.querySelector("svg")!.innerHTML.replace(/id="[^"]*"|url\(#[^)]*\)/g, "")).toBe(
    sleeping,
  );
});
