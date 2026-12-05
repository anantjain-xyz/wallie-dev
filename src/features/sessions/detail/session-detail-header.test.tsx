// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { SESSIONS_VIEW_STORAGE_KEY } from "@/components/app-shell/sessions-view-preference";
import { SessionDetailHeader } from "@/features/sessions/detail/session-detail-header";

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
});
