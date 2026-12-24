// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import fc from "fast-check";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { TOOLTIP_DELAY_MS } from "@/components/ui/portal-root";
import type { SessionListItem } from "@/features/sessions/types";

import { SessionLedgerRow } from "./session-ledger-row";
import { SessionsLedger } from "./session-row-actions";
import { anyListedSession, LISTED_AT, listedSession } from "./session-list-item.fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

setUpOverlayDom();
const viewport = { phone: false };
const { PointerEvent } = window;
beforeEach(() => {
  // The tooltip opens for a mouse and not for a finger, so the pointer type has to be real.
  vi.stubGlobal("PointerEvent", PointerEvent);
  vi.stubGlobal("matchMedia", (media: string) => ({
    addEventListener() {},
    matches: media.includes("max-width") ? viewport.phone : media.includes("reduce"),
    media,
    removeEventListener() {},
  }));
});

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
beforeAll(async () => {
  styleOf = await createClassStyler();
});

const options = fc.record({
  factoryName: fc.constantFrom(undefined, "Payments"),
  readOnly: fc.boolean(),
});
function renderRow(
  session: SessionListItem,
  row: Partial<Parameters<typeof SessionLedgerRow>[0]> = {},
) {
  cleanup();
  render(
    <OverlayProvider>
      <SessionsLedger>
        <SessionLedgerRow
          initialNow={LISTED_AT}
          scope="all"
          session={session}
          workspaceSlug="acme"
          {...row}
        />
      </SessionsLedger>
    </OverlayProvider>,
  );
  return document.querySelector<HTMLElement>("[data-list-nav-row]")!;
}
const text = (element: Element) => (element.textContent ?? "").trim();

describe("a row of the Sessions list", () => {
  // Fix: 53bcfe7f (#275)
  it("links to its session only through its visible title, and every link in it shows text of its own", () => {
    fc.assert(
      fc.property(anyListedSession, options, (session, row) => {
        const links = [...renderRow(session, row).querySelectorAll("a")];
        const toSession = links.filter((link) =>
          link.getAttribute("href")!.startsWith(`/w/acme/sessions/${session.number}`),
        );
        expect(toSession.map(text)).toEqual([session.title]);
        for (const link of links) {
          const visible = link.cloneNode(true) as Element;
          visible.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
          expect(text(visible)).not.toBe("");
          expect(styleOf(link.className, { coarsePointer: false, widthRem: 80 }).position).not.toBe(
            "absolute",
          );
        }
      }),
      { numRuns: 25 },
    );
  });

  // Fix: 4491ca19 (#953)
  it("truncates text only in elements that overflow can clip: block-level ones, or items of a flex or grid parent", () => {
    const wide = { coarsePointer: false, widthRem: 80 };
    const display = (element: Element) =>
      styleOf(element.getAttribute("class") ?? "", wide).display ??
      (element.tagName === "SPAN" || element.tagName === "A" ? "inline" : "block");
    fc.assert(
      fc.property(anyListedSession, options, (session, row) => {
        const ledgerRow = renderRow(session, row);
        const truncated = [...ledgerRow.querySelectorAll("*")].filter(
          (element) =>
            styleOf(element.getAttribute("class") ?? "", wide)["text-overflow"] === "ellipsis",
        );
        const repository =
          session.repositoryFullName ?? session.pullRequests[0]?.repositoryFullName;
        if (repository) expect(truncated.map(text)).toContain(repository);
        for (const element of truncated) {
          const clips =
            !display(element).startsWith("inline") ||
            /^(inline-)?(flex|grid)$/.test(display(element.parentElement!));
          expect(clips, element.outerHTML).toBe(true);
        }
      }),
      { numRuns: 15 },
    );
  });
});

describe("the actions of a session row", () => {
  // Fix: 7bad3bff (#1067)
  it("show the full session title as visible text on a coarse pointer, in the menu and in the phone sheet", async () => {
    await fc.assert(
      fc.asyncProperty(anyListedSession, async (session) => {
        for (const phone of [false, true]) {
          viewport.phone = phone;
          renderRow(session);
          const trigger = screen.getByRole("button", {
            name: `Actions for session #${session.number}`,
          });
          act(() => trigger.focus());
          await act(async () => void fireEvent.keyDown(trigger, { key: "Enter" }));
          const surface = await screen.findByRole(phone ? "dialog" : "menu");
          const screenSize = { coarsePointer: true, widthRem: phone ? 24 : 60 };
          const titles = [...surface.querySelectorAll("*")].filter((element) => {
            if (!text(element).endsWith(session.title)) return false;
            for (let at: Element | null = element; at; at = at.parentElement) {
              if (styleOf(at.getAttribute("class") ?? "", screenSize).display === "none")
                return false;
              if (at === surface) break;
            }
            return !element.closest(".sr-only");
          });
          expect(
            titles.length,
            `${phone ? "sheet" : "menu"}: ${surface.outerHTML}`,
          ).toBeGreaterThan(0);
        }
      }),
      { numRuns: 8 },
    );
  });

  // Fix: 18b6bb55 (#1174)
  it("open on a phone as a sheet that no tooltip covers and one Escape closes, whichever way and however long after hovering they were opened", async () => {
    const ways = ["click", "late click", "tap", "Enter", " ", "ArrowDown"] as const;
    vi.useFakeTimers();
    // Testing Library advances fake timers after each event only when it finds this global.
    vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.nat(TOOLTIP_DELAY_MS - 50),
          fc.nat(TOOLTIP_DELAY_MS),
          async (rest, later) => {
            for (const way of ways) {
              viewport.phone = true;
              const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
              renderRow(listedSession());
              const trigger = screen.getByRole("button", { name: "Actions for session #7" });
              const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
              if (way.endsWith("click")) {
                await user.hover(trigger);
                // A late click finds the tooltip open already.
                await wait(way === "click" ? rest : TOOLTIP_DELAY_MS + rest);
                await user.click(trigger);
              } else if (way === "tap") {
                await user.pointer([{ keys: "[TouchA>]", target: trigger }, { keys: "[/TouchA]" }]);
              } else {
                act(() => trigger.focus());
                await wait(rest);
                await user.keyboard(way === " " ? " " : `{${way}}`);
              }
              await wait(TOOLTIP_DELAY_MS + later);
              expect(screen.queryAllByRole("dialog"), way).toHaveLength(1);
              expect(screen.queryByRole("tooltip"), way).toBeNull();
              await user.keyboard("{Escape}");
              await wait(1_000);
              expect(screen.queryByRole("dialog"), way).toBeNull();
              cleanup();
            }
          },
        ),
        { numRuns: 6 },
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
