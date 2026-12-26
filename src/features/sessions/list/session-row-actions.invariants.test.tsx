// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionFilterKey, SessionListItem } from "@/features/sessions/types";

import type { SessionListPageData } from "./data";
import { listedSession } from "./session-list-item.fixtures";
import { SessionsPage } from "./sessions-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
setUpOverlayDom();

const SCOPES: SessionFilterKey[] = ["all", "active", "archived"];

/** `lost` is applied by the server, but its answer does not arrive. */
type Outcome = "done" | "refused" | "lost";
const outcome = fc.oneof(
  { arbitrary: fc.constant<Outcome>("done"), weight: 4 },
  { arbitrary: fc.constantFrom<Outcome>("refused", "lost"), weight: 1 },
);
const step = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant("toggle" as const),
      number: fc.constantFrom(1, 2),
      outcome,
    }),
    weight: 3,
  },
  { arbitrary: fc.record({ kind: fc.constant("undo" as const), outcome }), weight: 1 },
  { arbitrary: fc.constant({ kind: "refresh" as const }), weight: 2 },
  {
    arbitrary: fc.record({
      kind: fc.constant("scope" as const),
      scope: fc.constantFrom(...SCOPES),
    }),
    weight: 1,
  },
);
type Step = typeof step extends fc.Arbitrary<infer Value> ? Value : never;

const inScope = (session: SessionListItem, scope: SessionFilterKey) =>
  scope === "all" || (session.archivedAt !== null) === (scope === "archived");

/** Two sessions on the server, and the list page a reader has open. */
function openList(first: SessionFilterKey) {
  let clock = Date.parse("2026-12-01T10:00:00.000Z");
  const now = () => new Date((clock += 1_000)).toISOString();
  const server = [1, 2].map((number) =>
    listedSession({
      archivedAt: first === "archived" ? now() : null,
      id: `00000000-0000-4000-8000-00000000000${number}`,
      number,
      phaseStatus: "awaiting_review",
      updatedAt: now(),
    }),
  );
  let scope = first;
  let next: Outcome = "done";
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const session = server.find(({ id }) => url.startsWith(`/api/sessions/${id}`))!;
    if (next === "refused") return Response.json({ code: "conflict" }, { status: 409 });
    const { expectedArchivedAt } = JSON.parse(String(init.body ?? "{}")) as {
      expectedArchivedAt?: string;
    };
    if (init.method === "PATCH") {
      session.title = (JSON.parse(String(init.body)) as { title: string }).title;
      session.updatedAt = now();
    } else if (init.method === "POST") {
      session.archivedAt ??= now();
      session.updatedAt = now();
    } else if (!expectedArchivedAt || expectedArchivedAt === session.archivedAt) {
      session.archivedAt = null;
      session.updatedAt = now();
    }
    return next === "lost" ? new Response("", { status: 502 }) : Response.json(session);
  });
  const page = () => {
    const sessions = server.filter((session) => inScope(session, scope)).map((row) => ({ ...row }));
    const initialData: SessionListPageData = {
      hasAnySession: true,
      hasMore: false,
      nextCursor: null,
      onboarding: null,
      queryState: { cursor: null, query: "", scope, sort: "updated", stageSlug: null },
      scopeFacets: { active: 0, all: 0, archived: 0 },
      sessions,
      stageFacets: [],
      totalCount: sessions.length,
      workspace: { id: "workspace", name: "Acme", slug: "acme" },
    };
    return (
      <OverlayProvider>
        <SessionsPage initialData={initialData} />
      </OverlayProvider>
    );
  };
  const view = render(page());
  const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
  const openMenu = (trigger: HTMLElement) =>
    act(async () => {
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
    });
  return {
    listed: () => server.filter((session) => inScope(session, scope)).map(({ number }) => number),
    shown: () =>
      [...document.querySelectorAll('a[aria-label^="Open session #"]')]
        .filter((link) => !link.closest("[hidden]"))
        .map((link) => Number(link.getAttribute("aria-label")!.match(/#(\d+)/)![1])),
    show(to = scope) {
      scope = to;
      view.rerender(page());
    },
    /** Archives or unarchives a shown session from its menu. */
    async toggle(number: number, result: Outcome) {
      const trigger = document.querySelector<HTMLElement>(
        `button[aria-label="Actions for session #${number}"]`,
      );
      if (!trigger) return false;
      next = result;
      await openMenu(trigger);
      await click(screen.getByText(/^(Una|A)rchive session$/));
      // Archiving asks first.
      const confirm = document.querySelector<HTMLElement>('[role="alertdialog"] .ui-button-danger');
      if (confirm) await click(confirm);
      return true;
    },
    /** Renames a session from its menu, up to the moment the reader saves or gives up. */
    async rename(number: number, title: string, result: Outcome = "done") {
      next = result;
      await openMenu(screen.getByLabelText(`Actions for session #${number}`));
      await click(screen.getByText("Rename"));
      const input = screen.getByLabelText(`Session #${number} title`);
      await act(async () => {
        input.focus();
        fireEvent.change(input, { target: { value: title } });
      });
      return input;
    },
    async undo(result: Outcome) {
      const [button] = screen.queryAllByText("Undo");
      if (!button) return false;
      next = result;
      await click(button);
      return true;
    },
  };
}

describe("a session in the Sessions list", () => {
  // Fix: 5b549d13 (#834)
  it("is shown after every list refresh exactly when the server lists it for the scope, whatever was archived, unarchived, undone or refused before, and leaves the active and archived lists as soon as its change is confirmed", async () => {
    await fc.assert(
      fc
        .asyncProperty(
          fc.constantFrom(1, 2),
          fc.array(step, { maxLength: 5, minLength: 1 }),
          async (number, more) => {
            // Every run changes one session and refreshes, then goes on at random.
            const steps: Step[] = [
              { kind: "toggle", number, outcome: "done" },
              { kind: "refresh" },
              ...more,
              { kind: "refresh" },
            ];
            for (const first of SCOPES) {
              cleanup();
              const list = openList(first);
              let scope = first;
              let confirmed = true;
              for (const [index, next] of steps.entries()) {
                const example = JSON.stringify([first, ...steps.slice(0, index + 1)]);
                if (next.kind === "toggle" || next.kind === "undo") {
                  const ran =
                    next.kind === "undo"
                      ? await list.undo(next.outcome)
                      : await list.toggle(next.number, next.outcome);
                  if (ran && next.outcome === "lost") confirmed = false;
                  // Until a refresh, a restored session cannot join a list read without it.
                  if (confirmed && scope !== "all")
                    expect(list.listed(), example).toEqual(expect.arrayContaining(list.shown()));
                  continue;
                }
                if (next.kind === "scope") scope = next.scope;
                await act(async () => list.show(scope));
                confirmed = true;
                expect(list.shown(), example).toEqual(list.listed());
              }
            }
          },
        )
        .afterEach(cleanup),
      { numRuns: 4 },
    );
  });

  it("leaves the Archived list when an Undo raised in another scope is confirmed", async () => {
    const list = openList("all");
    await list.toggle(1, "done");
    await act(async () => list.show());
    await act(async () => list.show("archived"));
    expect(list.shown()).toEqual([1]);
    await list.undo("done");
    expect(list.shown()).toEqual([]);
  });

  // Fix: 5b549d13 (#834)
  it("hands the keyboard to the search field when archiving or unarchiving takes away the row that had it, in every scope that drops the row", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout"] });
    try {
      for (const scope of SCOPES)
        for (const number of [1, 2]) {
          const list = openList(scope);
          await list.toggle(number, "done");
          expect(list.shown()).toEqual([3 - number]);
          await act(async () => void vi.advanceTimersByTime(100));
          expect(document.activeElement).toBe(screen.getByRole("searchbox"));
          cleanup();
        }
    } finally {
      vi.useRealTimers();
    }
  });

  // Fix: 5b549d13 (#834)
  it("hands the keyboard back to the title link when renaming ends, whether a new or the same title was saved or it was given up, in every scope", async () => {
    const endings = [
      ["save", "Session"],
      ["save", "Another title"],
      ["Escape", "Another title"],
      ["cancel", "Another title"],
    ];
    for (const scope of SCOPES)
      for (const [way, title] of endings) {
        const list = openList(scope);
        const input = await list.rename(1, title);
        expect(document.activeElement).toBe(input);
        await act(async () => {
          if (way === "save") fireEvent.submit(input);
          else if (way === "Escape") fireEvent.keyDown(input, { key: "Escape" });
          else fireEvent.click(screen.getByLabelText(/^Cancel title edit/));
        });
        expect(document.activeElement, `${scope}, ${way}, ${title}`).toBe(
          screen.getByLabelText(/^Open session #1:/),
        );
        cleanup();
      }
  });

  it("marks the title field invalid and links it to the message exactly when the title is what was refused", async () => {
    for (const [title, outcome, invalid] of [
      ["", "done", true],
      ["  ", "done", true],
      ["Another title", "refused", false],
    ] as const) {
      const list = openList("all");
      const input = await list.rename(1, title, outcome);
      expect(input.getAttribute("aria-invalid")).toBeNull();
      await act(async () => void fireEvent.submit(input));
      const field = screen.getByLabelText("Session #1 title");
      const alert = screen.getAllByRole("alert").find(({ textContent }) => textContent)!;
      expect(field.getAttribute("aria-invalid"), title).toBe(invalid ? "true" : null);
      expect(field.getAttribute("aria-describedby"), title).toBe(alert.id);
      await act(async () => void fireEvent.change(field, { target: { value: "New title" } }));
      expect(field.getAttribute("aria-invalid")).toBeNull();
      expect(field.getAttribute("aria-describedby")).toBeNull();
      cleanup();
    }
  });
});
