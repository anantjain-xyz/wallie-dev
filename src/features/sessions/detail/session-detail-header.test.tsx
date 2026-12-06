// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { SESSIONS_VIEW_STORAGE_KEY } from "@/components/app-shell/sessions-view-preference";
import {
  SessionDetailHeader,
  sessionMetaStatus,
} from "@/features/sessions/detail/session-detail-header";

function header(props: Partial<Parameters<typeof SessionDetailHeader>[0]> = {}) {
  return createElement(SessionDetailHeader, {
    actions: null,
    sessionNumber: 7,
    title: "Session title",
    workspaceSlug: "acme",
    ...props,
  });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("SessionDetailHeader", () => {
  it("falls back to List when no preference is stored", () => {
    render(header());

    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme/sessions",
    );
  });

  it("falls back to Board when board is stored", () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
    render(header());

    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", "/w/acme");
  });

  it("falls back to List when list is stored", () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "list");
    render(header());

    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute(
      "href",
      "/w/acme/sessions",
    );
  });

  it.each([
    { href: "/w/acme/inbox?factory=all", label: "Inbox" },
    { href: "/w/acme/sessions?factory=all&q=release", label: "Sessions" },
  ] as const)(
    "always prioritizes an explicit browse return over the preference",
    (browseReturn) => {
      window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
      render(header({ browseReturn }));

      expect(screen.getByRole("link", { name: browseReturn.label })).toHaveAttribute(
        "href",
        browseReturn.href,
      );
    },
  );

  it("uses the List fallback for the server snapshot even when board is stored", () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");

    expect(renderToStaticMarkup(header())).toContain('href="/w/acme/sessions"');
  });

  it("keeps the breadcrumb name while the phone header shows an icon-only back link", () => {
    render(header());

    const link = screen.getByRole("link", { name: "Sessions" });
    expect(link.querySelector(".max-sm\\:sr-only")?.textContent).toBe("Sessions");
    expect(link.className).toContain("max-sm:min-w-11");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toContain("#7");
  });

  it("puts the session number, status and meta action on one phone-only meta line", () => {
    render(
      header({
        factoryName: "Default factory",
        metaAction: createElement("a", { href: "#session-context" }, "Session context"),
        status: "Plan · Awaiting review",
      }),
    );

    const meta = screen.getByText("Plan · Awaiting review").closest("p")!;
    expect(meta.textContent).toBe("#7 · Plan · Awaiting review · Default factory");
    expect(meta.className).toContain("truncate");
    const line = meta.parentElement!;
    expect(line.className).toContain("sm:hidden");
    expect(line.querySelector('a[href="#session-context"]')?.textContent).toBe("Session context");
  });

  it("shares the title row with the back link and actions only below sm", () => {
    render(header({ actions: createElement("button", { type: "button" }, "Archive") }));

    const title = screen.getByText("Session title");
    expect(title.className).toContain("col-start-2");
    expect(title.className).toContain("sm:col-span-2");
    expect(title.className).toContain("sm:row-start-2");
    expect(screen.getByRole("button", { name: "Archive" }).parentElement?.className).toContain(
      "col-start-3",
    );
  });

  it("drops the state from the meta line when the status block below repeats it", () => {
    expect(sessionMetaStatus("Land", "Changes requested", "Changes requested")).toBe("Land");
    expect(sessionMetaStatus("Land", "Changes requested", null)).toBe("Land · Changes requested");
    expect(sessionMetaStatus("Build", "Queued", "Changes requested")).toBe("Build · Queued");
  });
});
