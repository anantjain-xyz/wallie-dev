// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CursorConnectionPanel } from "@/features/settings/cursor-connection-panel";
import { useProviderAccessStatus } from "@/features/settings/provider-access-status";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Status = { checkedAt: string; connected: boolean; credentialTag: string };
const at = (second: number) => new Date(Date.now() + second * 1000).toISOString();

describe("provider access status", () => {
  // Fix: 5cb4f7de (#927)
  it("shows and reports only the latest check or change, in whatever order overlapping checks answer", async () => {
    const step = fc.oneof(
      { weight: 3, arbitrary: fc.record({ kind: fc.constant("check"), keep: fc.boolean() }) },
      { weight: 1, arbitrary: fc.record({ kind: fc.constant("change"), keep: fc.boolean() }) },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("answer"),
          keep: fc.boolean(),
          pick: fc.nat(),
          clock: fc.integer({ min: -30, max: 30 }),
          ok: fc.boolean(),
        }),
      },
    );
    const check = { kind: "check", keep: true };
    const answer = (pick: number) => ({ kind: "answer", keep: true, pick, clock: 0, ok: true });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 3, maxLength: 12 }), async (steps) => {
        const pending: { id: number; resolve: (response: Response) => void }[] = [];
        let actions = 0;
        vi.stubGlobal(
          "fetch",
          () => new Promise<Response>((resolve) => pending.push({ id: actions, resolve })),
        );
        const reported: string[] = [];
        const expectedReports: string[] = [];
        const first = { checkedAt: at(0), connected: true, credentialTag: "first" };
        const { result, unmount } = renderHook(() =>
          useProviderAccessStatus<Status>("/access", first, (next) =>
            reported.push(next.credentialTag),
          ),
        );
        let shown: string | null = "first";
        for (const next of steps) {
          await act(async () => {
            if (next.kind === "check") {
              actions += 1;
              if (!next.keep) shown = null;
              void result.current.refresh(next.keep);
            } else if (next.kind === "change") {
              actions += 1;
              shown = `change-${actions}`;
              expectedReports.push(shown);
              result.current.applyStatus({
                checkedAt: at(0),
                connected: !next.keep,
                credentialTag: shown,
              });
            } else if ("pick" in next && pending.length) {
              const [{ id, resolve }] = pending.splice(next.pick % pending.length, 1);
              const credentialTag = `check-${id}`;
              if (id === actions) {
                shown = next.ok ? credentialTag : null;
                if (next.ok) expectedReports.push(credentialTag);
              }
              resolve(
                Response.json(
                  { checkedAt: at(next.clock), connected: next.keep, credentialTag },
                  { status: next.ok ? 200 : 503 },
                ),
              );
              // Let the body parse and the hook settle inside this act.
              await new Promise((resolved) => setImmediate(resolved));
            }
          });
          expect(result.current.status?.credentialTag ?? null).toBe(shown);
          expect(reported).toEqual(expectedReports);
        }
        unmount();
      }),
      {
        examples: [
          [[check, check, answer(1), answer(0)]],
          [[check, { kind: "change", keep: true }, answer(0)]],
        ],
        numRuns: 60,
      },
    );
  });

  // Fix: 5cb4f7de (#927)
  it("keeps the most recently checked Cursor account, in whatever order the page passes statuses", () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 0, max: 50 }), { minLength: 2, maxLength: 5 }),
        (seconds) => {
          cleanup();
          const status = (second: number) => ({
            accountEmail: `checked-${second}@example.test`,
            checkedAt: at(second),
            connected: true,
            credentialTag: String(second),
          });
          const { container, rerender, unmount } = render(
            <CursorConnectionPanel initialStatus={status(seconds[0])} />,
          );
          seconds.forEach((second, index) => {
            rerender(<CursorConnectionPanel initialStatus={status(second)} />);
            const latest = Math.max(...seconds.slice(0, index + 1));
            expect(container.textContent?.match(/checked-\d+@/g)).toEqual([`checked-${latest}@`]);
          });
          unmount();
        },
      ),
      { examples: [[[5, 1]]], numRuns: 30 },
    );
  });
});
