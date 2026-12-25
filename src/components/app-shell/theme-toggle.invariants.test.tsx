// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";

setUpOverlayDom();

const themes = ["dark", "light", "system"] as const;
type Visit = {
  page?: string;
  prefersDark: boolean;
  saved: string | null;
  storageBlocked: boolean;
};
/** All that the browser can know when the page loads: the saved setting, and what the page shows. */
const visits: Visit[] = [undefined, ...themes].flatMap((page) =>
  [null, ...themes, "sepia"].flatMap((saved) =>
    [false, true].flatMap((prefersDark) =>
      [false, true].map((storageBlocked) => ({ page, prefersDark, saved, storageBlocked })),
    ),
  ),
);

function arrange({ page, prefersDark, saved, storageBlocked }: Visit) {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  window.localStorage.clear();
  if (saved) window.localStorage.setItem("wallie-theme", saved);
  if (storageBlocked)
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
  vi.stubGlobal("matchMedia", (media: string) => ({
    addEventListener() {},
    matches: prefersDark && media.includes("dark"),
    media,
    removeEventListener() {},
  }));
  const root = document.documentElement;
  if (page) root.dataset.themePreference = page;
  else delete root.dataset.themePreference;
  const known = themes.find((theme) => theme === (storageBlocked ? null : saved));
  return page ?? known ?? "system";
}

/** The themes a control names, by its label or its picture. */
function named(html: string): string[] {
  const label = html.match(/aria-label="([^"]*)"/)?.[1] ?? "";
  return [
    ...themes.filter((theme) => label.toLowerCase().includes(theme)),
    ...(html.includes("<svg") ? ["a picture"] : []),
  ];
}

describe("theme button", () => {
  // Fix: 1c74104f (#276)
  it("is served without naming a theme and hydrates cleanly to the saved one, whatever was saved", () => {
    const server = renderToString(<ThemeToggle />);
    for (const visit of visits) {
      const preference = arrange(visit);
      const html = renderToString(<ThemeToggle />);
      expect(html, JSON.stringify(visit)).toBe(server);
      expect(named(html)).toEqual([]);

      const container = document.body.appendChild(document.createElement("div"));
      container.innerHTML = html;
      const problems: unknown[] = [];
      render(<ThemeToggle />, {
        container,
        hydrate: true,
        onRecoverableError: (error) => problems.push(error),
      });
      expect(problems).toEqual([]);
      expect(named(container.innerHTML)).toEqual([preference, "a picture"]);
    }
  });

  // Fix: 9b1ae914 (#815)
  it("says the theme in its name alone and never claims to be pressed, for every theme it reaches", () => {
    for (const visit of visits) {
      arrange(visit);
      const container = document.body.appendChild(document.createElement("div"));
      container.innerHTML = renderToString(<ThemeToggle />);
      render(<ThemeToggle />, { container, hydrate: true });
      const button = container.querySelector("button")!;
      const names = new Set<string | null>();
      for (let click = 0; click < 4; click += 1) {
        names.add(button.getAttribute("aria-label"));
        expect(button.getAttribute("aria-pressed")).toBeNull();
        fireEvent.click(button);
      }
      // Its name does change with the theme, which is why a pressed state would contradict it.
      expect(names.size).toBe(3);
    }
  });
});
