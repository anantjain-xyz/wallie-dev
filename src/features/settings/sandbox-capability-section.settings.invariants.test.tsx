// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { capabilityNames } from "@/features/onboarding/check-presentation";
import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";
import type {
  SandboxCapabilityCheckState,
  SandboxCapabilityName,
} from "@/lib/sandbox-capabilities/contracts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Section = ComponentProps<typeof SandboxCapabilitySection>;

const repositories = [{ fullName: "acme/app", id: "repository", isArchived: false }];
const checkState = (overrides: Partial<SandboxCapabilityCheckState>) =>
  ({
    capabilities: {},
    checkedAt: "2026-12-01T09:00:00.000Z",
    errorText: null,
    githubRepositoryId: "repository",
    id: "check",
    sandboxProvider: "e2b",
    sandboxVercelProjectId: null,
    sandboxVercelTeamId: null,
    status: "success",
    ...overrides,
  }) satisfies SandboxCapabilityCheckState;
const setFlashMessage = () => undefined;
const section = (initialCheck: Section["initialCheck"], target?: Section["definitionTarget"]) => (
  <SandboxCapabilitySection
    canManage
    definitionTarget={target}
    initialCheck={initialCheck}
    repositories={repositories}
    sandboxConnected
    setFlashMessage={setFlashMessage}
    workspaceId="workspace"
  />
);

const failedPolls = {
  "server error": () => Response.json({ error: "Failed." }, { status: 500 }),
  "no check": () => Response.json({ check: null }),
  "not JSON": () => new Response("<html>"),
  "lost connection": () => Promise.reject(new TypeError("Failed to fetch")),
};

describe("sandbox check progress", () => {
  const poll = fc.constantFrom(
    "running" as const,
    ...(Object.keys(failedPolls) as (keyof typeof failedPolls)[]),
  );

  // Fix: 49448449 (#116)
  it("follows a check that is already running through any failed polls to its result, then offers a new one", async () => {
    vi.useFakeTimers();
    await fc.assert(
      fc.asyncProperty(
        fc.array(poll, { maxLength: 5 }),
        fc.constantFrom("success" as const, "error" as const),
        async (polls, final) => {
          cleanup();
          let next: (typeof polls)[number] | typeof final = final;
          const fetch = vi.fn(async () =>
            next in failedPolls
              ? failedPolls[next as keyof typeof failedPolls]()
              : Response.json({
                  check: checkState({ status: next as SandboxCapabilityCheckState["status"] }),
                }),
          );
          vi.stubGlobal("fetch", fetch);
          render(section(checkState({ status: "running" })));
          for (const [index, outcome] of polls.entries()) {
            next = outcome;
            await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
            expect(fetch).toHaveBeenCalledTimes(index + 1);
            expect(screen.getByRole("button", { name: "Checking…" })).toBeDisabled();
            expect(screen.queryAllByRole("alert")).toHaveLength(outcome === "running" ? 0 : 1);
          }
          next = final;
          await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
          expect(screen.getByRole("button", { name: "Run sandbox check" })).toBeEnabled();
          expect(screen.queryAllByRole("alert")).toHaveLength(final === "error" ? 1 : 0);
          await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
          expect(fetch).toHaveBeenCalledTimes(polls.length + 1);
          cleanup();
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe("sandbox check results", () => {
  // Fix: ca1607fc (#214)
  it("calls a capability blocked only when it failed with a recorded detail, and not started when nothing was recorded", () => {
    const names = Object.keys(capabilityNames) as SandboxCapabilityName[];
    const result = fc.option(
      fc.record({ detail: fc.constantFrom(null, "", "exit 1", "v24.0.0"), ok: fc.boolean() }),
      { nil: undefined },
    );
    fc.assert(
      fc.property(
        fc.tuple(...names.map(() => result)),
        fc.constantFrom("success" as const, "error" as const, "running" as const),
        (results, status) => {
          cleanup();
          const capabilities = Object.fromEntries(
            names.map((name, index) => [name, results[index]]),
          );
          const { unmount } = render(section(checkState({ capabilities, status })));
          const shown = names.map((name) => {
            const card = screen.getByText(capabilityNames[name]).parentElement!;
            return card.textContent!.replace(capabilityNames[name], "");
          });
          expect(shown).toEqual(
            results.map((entry) =>
              entry?.ok ? "Healthy" : entry?.detail ? "Blocked" : "Not started",
            ),
          );
          unmount();
        },
      ),
      { examples: [[names.map(() => undefined), "running"]], numRuns: 20 },
    );
  });

  // Fix: 2d8f24a2 (#964)
  it("shows different times for any two checks at least a minute apart, on the same day or not", () => {
    const minute = 60_000;
    const day = 24 * 60;
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 * 365 * day }),
        fc.oneof(fc.integer({ min: 1, max: day }), fc.integer({ min: 1, max: 365 * day })),
        fc.nat({ max: minute - 1 }),
        (start, gap, offset) => {
          cleanup();
          const shown = [start, start + gap].map((minutes) => {
            const time = Date.UTC(2025, 0, 1) + minutes * minute + offset;
            const { container, unmount } = render(
              section(checkState({ checkedAt: new Date(time).toISOString() })),
            );
            const text = container.textContent;
            unmount();
            return text;
          });
          expect(shown[0]).not.toBe(shown[1]);
        },
      ),
      { examples: [[0, 1, 0]], numRuns: 30 },
    );
  });

  // Fix: 97823440 (#939)
  it("never shows another definition's result while a definition's check is loading, failed or loaded", async () => {
    const load = fc.record({
      id: fc.constantFrom("one", "two", "three"),
      kind: fc.constantFrom("draft" as const, "revision" as const),
      outcome: fc.constantFrom("found", "none", "refused", "lost", "pending"),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(load, { minLength: 2, maxLength: 5 }), async (loads) => {
        cleanup();
        let current = loads[0]!;
        vi.stubGlobal("fetch", (url: string) => {
          const query = new URLSearchParams(url.split("?")[1]);
          const target = query.get("draftId") ?? `published ${query.get("revisionId")}`;
          if (current.outcome === "pending") return new Promise(() => {});
          if (current.outcome === "lost") return Promise.reject(new TypeError("Failed to fetch"));
          if (current.outcome === "refused") {
            return Promise.resolve(Response.json({}, { status: 500 }));
          }
          // The unknown capability name carries the target into the page.
          const capabilities = { [`<${target}>`]: { detail: null, ok: true } };
          return Promise.resolve(
            Response.json({
              check: current.outcome === "found" ? checkState({ capabilities }) : null,
            }),
          );
        });
        const view = () =>
          section(null, {
            endpoint: "/capability-check",
            id: current.id,
            kind: current.kind,
            repositoryId: "repository",
          });
        const { container, rerender } = render(view());
        const shown = () => container.textContent?.match(/<.*?>/g) ?? [];
        let previous = "";
        for (const next of loads) {
          current = next;
          const own = next.kind === "draft" ? `<${next.id}>` : `<published ${next.id}>`;
          rerender(view());
          expect(shown().filter((result) => result !== own)).toEqual([]);
          await act(async () => new Promise((resolve) => setImmediate(resolve)));
          // A changed target loads again. Going back to it may show its own earlier result meanwhile.
          if (own !== previous && next.outcome !== "pending") {
            expect(shown()).toEqual(next.outcome === "found" ? [own] : []);
          }
          expect(shown().filter((result) => result !== own)).toEqual([]);
          previous = own;
        }
        cleanup();
      }),
      {
        examples: [
          [
            [
              { id: "one", kind: "draft", outcome: "found" },
              { id: "two", kind: "draft", outcome: "refused" },
            ],
          ],
        ],
        numRuns: 25,
      },
    );
  });

  it("shows a failed status poll only beside the running check it was for", async () => {
    vi.useFakeTimers();
    const target = fc.record({
      id: fc.constantFrom("one", "two", "three"),
      poll: fc.constantFrom("server error" as const, "lost connection" as const),
      status: fc.constantFrom("running" as const, "success" as const, "none" as const),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(target, { minLength: 2, maxLength: 5 }), async (targets) => {
        cleanup();
        let current = targets[0]!;
        let loaded = "";
        vi.stubGlobal("fetch", async () => {
          // The first read of a target loads its check; the later ones poll it.
          if (loaded === current.id) return failedPolls[current.poll]();
          loaded = current.id;
          const { id, status } = current;
          return Response.json({ check: status === "none" ? null : checkState({ id, status }) });
        });
        const view = () =>
          section(null, {
            endpoint: "/capability-check",
            id: current.id,
            kind: "revision",
            repositoryId: "repository",
          });
        const { rerender } = render(view());
        const failure = () => screen.queryByText(/^Couldn’t refresh sandbox check status/);
        for (const [index, next] of targets.entries()) {
          if (next.id === targets[index - 1]?.id) continue;
          current = next;
          rerender(view());
          expect(failure()).toBeNull();
          await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
          expect(failure()).toBeNull();
          await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)));
          expect(failure() !== null).toBe(next.status === "running");
        }
        cleanup();
      }),
      {
        examples: [
          [
            [
              { id: "one", poll: "lost connection", status: "running" },
              { id: "two", poll: "lost connection", status: "success" },
            ],
          ],
        ],
        numRuns: 25,
      },
    );
  });
});
