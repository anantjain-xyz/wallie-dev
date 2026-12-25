// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PortalRootProvider } from "@/components/ui/portal-root";

import { ImprovementReviewForm } from "./improvement-review-form";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const REVIEWER = "63700000-0000-4000-8000-000000000003";
const revisionId = (index: number) => `63700000-0000-4000-8000-10000000000${index}`;
type Shown = { revision: number; version: number };

function form({ revision, version }: Shown) {
  return (
    <ImprovementReviewForm
      canReview
      endpoint="/api/test/review"
      proposalRevisionId={revisionId(revision)}
      reviewVersion={version}
      reviewerMemberId={REVIEWER}
      revisionNumber={revision + 1}
    />
  );
}

/** What each request was for, in the order they were sent. */
function sent(fetch: { mock: { calls: unknown[][] } }) {
  return fetch.mock.calls.map((call) => {
    const command = JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>;
    delete command.requestId;
    return command;
  });
}
const command = (shown: Shown, action: string, note: string) => ({
  action,
  expectedReviewVersion: shown.version,
  note,
  proposalRevisionId: revisionId(shown.revision),
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pair = fc.record({ revision: fc.nat(1), version: fc.nat(1) });
const dismissStep = fc.oneof(
  { arbitrary: fc.record({ type: fc.constant("open" as const) }), weight: 3 },
  { arbitrary: fc.record({ shown: pair, type: fc.constant("show" as const) }), weight: 3 },
  { arbitrary: fc.record({ type: fc.constantFrom("cancel" as const, "confirm") }), weight: 1 },
);

const actions = {
  comment: "Add comment",
  investigate: "Mark for investigation",
  revise: "Request revision",
};
const round = fc.record({
  action: fc.constantFrom("comment" as const, "investigate", "revise"),
  next: fc.constantFrom("same" as const, "newer version", "newer revision", "newer revision"),
  reply: fc.constantFrom("conflict" as const, "conflict", "refused", "saved"),
  typed: fc.boolean(),
});

describe("improvement review form invariants", () => {
  // Fix: 3f517447 (#831)
  it("sends a dismissal only from a confirmation that is open for the revision and review version on screen", () => {
    fc.assert(
      fc.property(pair, fc.array(dismissStep, { maxLength: 8, minLength: 1 }), (first, steps) => {
        const fetch = vi.fn(() => new Promise<Response>(() => {}));
        vi.stubGlobal("fetch", fetch);
        window.sessionStorage.clear();
        let shown = first;
        let target: Shown | null = null;
        const page = render(form(shown), { wrapper: PortalRootProvider });
        const dialog = () => screen.queryByRole("alertdialog");
        try {
          for (const step of steps) {
            const open = dialog();
            if (step.type === "show") {
              shown = step.shown;
              page.rerender(form(shown));
            } else if (step.type === "open" && !open) {
              fireEvent.click(screen.getByRole("button", { name: "Dismiss revision" }));
              target = shown;
            } else if (step.type === "cancel" && open) {
              fireEvent.click(within(open).getByRole("button", { name: "Cancel" }));
              target = null;
            } else if (step.type === "confirm" && open) {
              expect(open.textContent).toContain(`Dismiss revision ${shown.revision + 1}?`);
              fireEvent.click(within(open).getByRole("button", { name: "Dismiss revision" }));
              expect(sent(fetch)).toEqual([command(shown, "dismiss", "")]);
              return;
            }
            expect(fetch).not.toHaveBeenCalled();
            expect(dialog() !== null).toBe(
              target?.revision === shown.revision && target.version === shown.version,
            );
          }
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  });

  it("keeps a confirmed dismissal open with its error until it is saved, and resends the same request while its result is unknown", async () => {
    const failures = {
      conflict: { reply: () => Response.json({ error: "Review changed." }, { status: 409 }) },
      lost: { reply: () => Promise.reject(new TypeError("Failed to fetch")) },
      refused: { reply: () => Response.json({ error: "Not allowed." }, { status: 403 }) },
      unknown: { reply: () => Response.json({ error: "Raw" }, { status: 503 }) },
    };
    const unconfirmed = "Could not confirm the review was saved. Retry this review.";
    const failure = fc.constantFrom("lost" as const, "refused" as const, "unknown" as const);
    await fc.assert(
      fc.asyncProperty(
        fc.array(failure, { maxLength: 3 }),
        fc.constantFrom("saved" as const, "conflict" as const, "cancel" as const),
        async (failed, end) => {
          cleanup();
          window.sessionStorage.clear();
          const ids: string[] = [];
          let settle: (reply: Response | Promise<Response>) => void = () => {};
          vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
            ids.push(JSON.parse(init.body as string).requestId);
            return new Promise<Response>((resolve) => (settle = resolve));
          });
          render(form({ revision: 0, version: 0 }), { wrapper: PortalRootProvider });
          fireEvent.click(screen.getByRole("button", { name: "Dismiss revision" }));
          const dialog = () => screen.getByRole("alertdialog");
          const confirm = () => within(dialog()).getByRole("button", { name: "Dismiss revision" });
          const answer = async (reply: () => Response | Promise<Response>) => {
            fireEvent.click(confirm());
            expect(dialog().getAttribute("aria-busy")).toBe("true");
            expect(dialog().textContent).toContain("Dismissing revision…");
            await act(async () => settle(reply()));
          };
          let open: string | null = null;
          for (const kind of failed) {
            await answer(failures[kind].reply);
            if (open) expect(ids.at(-1)).toBe(open);
            // A refusal settles a first request, but not a resent one.
            const settled: boolean = kind === "refused" && !open;
            open = settled ? null : ids.at(-1)!;
            expect(within(dialog()).getByRole("alert").textContent).toBe(
              settled ? "Not allowed." : unconfirmed,
            );
          }
          if (end === "cancel") {
            fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
            expect(screen.queryByRole("alertdialog")).toBeNull();
            expect(screen.queryByRole("button", { name: "Retry same review" }) !== null).toBe(
              open !== null,
            );
            if (failed.length) expect(screen.getByRole("alert")).toBeTruthy();
          } else if (end === "conflict") {
            await answer(failures.conflict.reply);
            expect(within(dialog()).getByRole("alert").textContent).toBe("Review changed.");
            expect(confirm()).toHaveProperty("disabled", true);
            fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
            expect(screen.getByRole("button", { name: "Reload review" })).toBeTruthy();
          } else {
            await answer(() =>
              Response.json({
                replay: false,
                event: {
                  action: "dismiss",
                  actorMemberId: REVIEWER,
                  actorName: null,
                  createdAt: "2026-11-21T21:00:00Z",
                  id: revisionId(9),
                  note: "",
                  version: 1,
                },
              }),
            );
            expect(screen.queryByRole("alertdialog")).toBeNull();
            expect(screen.getByRole("status").textContent).toBe("Review saved.");
          }
        },
      ),
      { examples: [[["lost"], "saved"]], numRuns: 30 },
    );
  });

  // Fix: 3f517447 (#831)
  it("sends a note only for the revision it was written on, keeps every note refused by a conflict readable, and blocks only the version that conflicted", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(round, { maxLength: 5, minLength: 2 }),
        fc.boolean(),
        async (rounds, storageWorks) => {
          window.sessionStorage.clear();
          const storage = vi.spyOn(Storage.prototype, "setItem");
          if (!storageWorks)
            storage.mockImplementation(() => {
              throw new DOMException("Denied", "SecurityError");
            });
          let respond = () => Response.error();
          const fetch = vi.fn(async () => respond());
          vi.stubGlobal("fetch", fetch);
          let shown: Shown = { revision: 0, version: 0 };
          let note = "";
          let conflict: Shown | null = null;
          const refused = new Map<number, string>();
          const expected: ReturnType<typeof command>[] = [];
          const page = render(form(shown), { wrapper: PortalRootProvider });
          try {
            for (const [index, { action, next, reply, typed }] of rounds.entries()) {
              const blocked =
                conflict?.revision === shown.revision && conflict.version === shown.version;
              const editor = screen.queryByRole("textbox", { name: "Review note" });
              expect(editor === null).toBe(blocked);
              if (editor) {
                if (typed) {
                  note = `note ${index}`;
                  fireEvent.change(editor, { target: { value: note } });
                }
                expect(editor).toHaveProperty("value", note);
                respond = () =>
                  reply === "saved"
                    ? Response.json({
                        event: {
                          action,
                          actorMemberId: REVIEWER,
                          actorName: "Reviewer",
                          createdAt: "2026-11-21T21:00:00Z",
                          id: "63700000-0000-4000-8000-000000000002",
                          note,
                          version: shown.version + 1,
                        },
                        replay: false,
                      })
                    : Response.json(
                        { error: "Refused." },
                        { status: reply === "conflict" ? 409 : 422 },
                      );
                await act(async () => {
                  fireEvent.click(screen.getByRole("button", { name: actions[action] }));
                });
                // An empty comment has nothing to send.
                if (action !== "comment" || note) {
                  expected.push(command(shown, action, note));
                  if (reply === "conflict") {
                    conflict = shown;
                    if (note) refused.set(shown.revision, note);
                  }
                  if (reply === "saved") shown = { ...shown, version: shown.version + 1 };
                  if (reply !== "refused") note = "";
                }
              }
              if (next === "newer revision") {
                shown = { revision: shown.revision + 1, version: 0 };
                note = "";
              } else if (next === "newer version") {
                shown = { ...shown, version: shown.version + 1 };
              }
              await act(async () => page.rerender(form(shown)));

              expect(sent(fetch)).toEqual(expected);
              for (const [revision, text] of refused) {
                const draft = screen.getByRole("textbox", {
                  name: `Unsubmitted note · Revision ${revision + 1}`,
                });
                expect(draft).toHaveProperty("value", text);
                expect(draft).toHaveProperty("readOnly", true);
              }
            }
          } finally {
            cleanup();
            storage.mockRestore();
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});
