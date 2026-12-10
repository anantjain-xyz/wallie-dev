// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import { MonitorIcon } from "@/components/shared/icons/monitor-icon";
import { MoonIcon } from "@/components/shared/icons/moon-icon";
import { SunIcon } from "@/components/shared/icons/sun-icon";

const iconMarkup = {
  dark: renderToStaticMarkup(<MoonIcon className="h-3.5 w-3.5" />),
  light: renderToStaticMarkup(<SunIcon className="h-3.5 w-3.5" />),
  system: renderToStaticMarkup(<MonitorIcon className="h-3.5 w-3.5" />),
};

let prefersDark = false;

function clearThemeState() {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themePreference;
}

beforeEach(() => {
  prefersDark = false;
  clearThemeState();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      addEventListener: vi.fn(),
      matches: query === "(prefers-color-scheme: dark)" && prefersDark,
      media: query,
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearThemeState();
});

function expectStep(
  button: HTMLElement,
  step: { icon: keyof typeof iconMarkup; label: string; stored: string | null; theme: string },
) {
  expect(button).toHaveAccessibleName(step.label);
  expect(button.querySelector("svg")?.outerHTML).toBe(iconMarkup[step.icon]);
  expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  expect(document.documentElement.dataset.theme).toBe(step.theme);
  expect(window.localStorage.getItem("wallie-theme")).toBe(step.stored);
}

describe("ThemeToggle", () => {
  it("cycles System → Dark → Light → System and names the next step", () => {
    document.documentElement.dataset.theme = "light";
    render(<ThemeToggle />);
    const button = screen.getByRole("button");

    expectStep(button, {
      icon: "dark",
      label: "Switch to dark mode",
      stored: null,
      theme: "light",
    });

    fireEvent.click(button);
    expectStep(button, {
      icon: "light",
      label: "Switch to light mode",
      stored: "dark",
      theme: "dark",
    });
    expect(document.documentElement.dataset.themePreference).toBe("dark");

    fireEvent.click(button);
    expectStep(button, {
      icon: "system",
      label: "Switch to system theme",
      stored: "light",
      theme: "light",
    });
    expect(document.documentElement.dataset.themePreference).toBe("light");

    prefersDark = true;
    fireEvent.click(button);
    expectStep(button, {
      icon: "dark",
      label: "Switch to dark mode",
      stored: "system",
      theme: "dark",
    });
    expect(document.documentElement.dataset.themePreference).toBe("system");
  });

  it("treats a legacy stored light choice as Light, so the next click returns to System", () => {
    window.localStorage.setItem("wallie-theme", "light");
    document.documentElement.dataset.theme = "light";
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: "Switch to system theme" });

    prefersDark = true;
    fireEvent.click(button);
    expectStep(button, {
      icon: "dark",
      label: "Switch to dark mode",
      stored: "system",
      theme: "dark",
    });
  });

  it("prefers the first-paint preference attribute over storage", () => {
    window.localStorage.setItem("wallie-theme", "light");
    document.documentElement.dataset.themePreference = "dark";
    render(<ThemeToggle />);

    expect(screen.getByRole("button")).toHaveAccessibleName("Switch to light mode");
  });

  it("falls back to System for an unknown stored value", () => {
    window.localStorage.setItem("wallie-theme", "sepia");
    render(<ThemeToggle />);

    expect(screen.getByRole("button")).toHaveAccessibleName("Switch to dark mode");
  });

  it("keeps cycling for this page view when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<ThemeToggle />);
    const button = screen.getByRole("button");

    const labels = [button.getAttribute("aria-label")];
    for (let click = 0; click < 3; click += 1) {
      act(() => fireEvent.click(button));
      labels.push(button.getAttribute("aria-label"));
    }

    expect(labels).toEqual([
      "Switch to dark mode",
      "Switch to light mode",
      "Switch to system theme",
      "Switch to dark mode",
    ]);
    expect(document.documentElement.dataset.themePreference).toBe("system");
  });

  it("works without matchMedia by resolving System as light", () => {
    vi.stubGlobal("matchMedia", undefined);
    window.localStorage.setItem("wallie-theme", "light");
    render(<ThemeToggle />);

    fireEvent.click(screen.getByRole("button", { name: "Switch to system theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("server-renders a neutral label without an icon", () => {
    const html = renderToString(<ThemeToggle />);

    expect(html).toContain('aria-label="Toggle color theme"');
    expect(html).not.toContain("<svg");
  });
});
