// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ThemeSync } from "./theme-sync";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});

describe("ThemeSync", () => {
  it("restores the previous theme when the override is removed or unmounted", () => {
    document.documentElement.dataset.theme = "light";
    const { rerender, unmount } = render(<ThemeSync theme="dark" />);
    expect(document.documentElement.dataset.theme).toBe("dark");
    rerender(<ThemeSync theme={null} />);
    expect(document.documentElement.dataset.theme).toBe("light");
    rerender(<ThemeSync theme="dark" />);
    unmount();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("removes the attribute when there was none before", () => {
    const { unmount } = render(<ThemeSync theme="dark" />);
    unmount();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
