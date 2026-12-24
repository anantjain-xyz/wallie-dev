// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionCreationFactory } from "@/features/sessions/client";
import {
  useSessionCreationDestination,
  type SessionCreationScope,
} from "@/features/sessions/creation-destination";

const load = vi.hoisted(() => vi.fn<() => Promise<SessionCreationFactory[]>>());
vi.mock("@/features/sessions/client", () => ({ loadSessionCreationFactoriesFromClient: load }));

afterEach(cleanup);

const catalog = [
  { id: "bench", name: "Bench" },
  { id: "central", name: "Central" },
  { id: "mobile", name: "Mobile" },
];
const list = fc.subarray(catalog);
const some = fc.subarray(catalog, { minLength: 1 });
const step = fc.oneof(
  { arbitrary: fc.record({ factories: list, kind: fc.constant("loaded" as const) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("failed" as const) }), weight: 3 },
  { arbitrary: fc.record({ factories: some, kind: fc.constant("shell" as const) }), weight: 1 },
  {
    arbitrary: fc.record({ kind: fc.constantFrom("toggle", "reload", "context", "late") }),
    weight: 3,
  },
);
const scope = fc.constantFrom<SessionCreationScope>(
  { kind: "all" },
  { factory: catalog[0], kind: "factory" },
  { kind: "unavailable" },
);
const ids = (factories: readonly SessionCreationFactory[] | null) =>
  factories && factories.map(({ id }) => id).sort();

describe("useSessionCreationDestination", () => {
  // Fix: 54fde8b3 (#1045)
  it("offers the latest factory list it was given or loaded, without an error, through every pending, failed or repeated load once that list is not empty", async () => {
    await fc.assert(
      fc.asyncProperty(
        scope,
        fc.option(list, { nil: undefined }),
        fc.array(step, { maxLength: 10 }),
        some,
        async (creationScope, initial, steps, shell) => {
          cleanup();
          const requests: PromiseWithResolvers<SessionCreationFactory[]>[] = [];
          const settled = new Set<(typeof requests)[number]>();
          load.mockReset().mockImplementation(() => {
            const request = Promise.withResolvers<SessionCreationFactory[]>();
            requests.push(request);
            return request.promise;
          });
          const props = { context: 0, initial, open: true };
          const view = renderHook(
            (input: typeof props) =>
              useSessionCreationDestination(
                creationScope,
                input.open,
                "workspace-1",
                `page-${input.context}`,
                input.initial,
              ),
            { initialProps: { ...props } },
          );
          let known: readonly SessionCreationFactory[] | null = initial ?? null;
          const check = (when: string) => {
            const { catalogReady, error, factories, isLoading } = view.result.current;
            expect(ids(factories), when).toEqual(ids(known));
            if (!known?.length) return;
            expect({ catalogReady, error, isLoading }, when).toEqual({
              catalogReady: true,
              error: null,
              isLoading: false,
            });
          };
          check("first render");
          const ending = [
            { factories: shell, kind: "shell" as const },
            { kind: "failed" as const },
            { kind: "reload" as const },
            { kind: "failed" as const },
          ];
          for (const action of [...steps, ...ending]) {
            const current = requests.at(-1);
            if (action.kind === "loaded") {
              await act(async () => current?.resolve(action.factories));
              // A closed dialog has given up on its load, and an answered one cannot answer again.
              if (props.open && current && !settled.has(current)) known = action.factories;
              if (current) settled.add(current);
            } else if (action.kind === "failed") {
              await act(async () => current?.reject(new Error("Offline")));
              if (current) settled.add(current);
            } else if (action.kind === "late") {
              await act(async () => requests.at(-2)?.resolve([]));
            } else if (action.kind === "reload") {
              await act(async () => view.result.current.reload());
            } else {
              if (action.kind === "shell") {
                if (JSON.stringify(props.initial) !== JSON.stringify(action.factories))
                  known = action.factories;
                props.initial = action.factories;
              } else if (action.kind === "toggle") props.open = !props.open;
              else props.context += 1;
              await act(async () => view.rerender({ ...props }));
            }
            check(action.kind);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
