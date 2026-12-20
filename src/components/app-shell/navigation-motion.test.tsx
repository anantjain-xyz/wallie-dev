// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RouteEntrance, WorkspaceNavigation } from "./navigation-motion";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.reducedMotion;
});

it("waits for streamed content and does not replay for same-route updates", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  const view = (pathname: string, loading: boolean, title: string) => (
    <main id="main-content">
      <RouteEntrance pathname={pathname} />
      <section data-route-loading={loading ? true : undefined}>
        <h1>{title}</h1>
      </section>
    </main>
  );
  const result = render(view("/first", false, "First page"));
  expect(animate).not.toHaveBeenCalled();
  result.rerender(view("/second", true, "Loading"));
  expect(animate).not.toHaveBeenCalled();
  result.rerender(view("/second", false, "Second page"));
  await waitFor(() => expect(animate).toHaveBeenCalledOnce());
  result.rerender(view("/second", false, "Background update"));
  expect(animate).toHaveBeenCalledOnce();
  result.unmount();
  expect(cancel).toHaveBeenCalledOnce();
});

it("keeps the highlight on its link when rows load above it without resizing the navigation", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  // jsdom lays nothing out: each element is one 36px row among its siblings.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(36);
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return 36 * Array.from(this.parentElement?.children ?? []).indexOf(this);
  });
  const view = (bots: string[]) => (
    <WorkspaceNavigation pathname="/w/acme/inbox">
      {bots.map((bot) => (
        <a data-bot-row="" href={`#${bot}`} key={bot}>
          {bot}
        </a>
      ))}
      <a aria-current="page" href="#inbox">
        Inbox
      </a>
    </WorkspaceNavigation>
  );
  const result = render(view(["Wallie"]));
  const nav = screen.getByRole("navigation", { name: "Workspace navigation" });
  // The indicator is the first child, then the bot's row, then Inbox.
  expect(nav.style.getPropertyValue("--nav-y")).toBe("72px");
  // The bot list arrives: Inbox moves down two rows and the navigation keeps its size.
  result.rerender(view(["Wallie", "Research", "Release manager"]));
  await waitFor(() => expect(nav.style.getPropertyValue("--nav-y")).toBe("144px"));
  expect(nav.dataset.indicatorReady).toBe("true");
});
