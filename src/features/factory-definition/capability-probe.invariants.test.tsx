// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import { SANDBOX_PROVIDERS } from "@/lib/sandbox-connections/contracts";

import { FactoryCapabilityProbe } from "./capability-probe";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const repositoryId = id(7);
const outdated = "This result doesn’t verify the selected setup.";

async function probe(
  setup: { provider: string; revision: string | null | undefined },
  check: { provider: string; revision: string | null },
  runtimes: number,
) {
  vi.stubGlobal("fetch", async () => ({
    ok: true,
    json: async () => ({
      check: {
        id: id(41),
        checkedAt: "2026-12-01T00:00:00.000Z",
        capabilities: {},
        githubRepositoryId: repositoryId,
        sandboxProvider: check.provider,
        sandboxConnectionRevision: check.revision,
        status: "success",
      },
    }),
  }));
  const reported = vi.fn<(current: boolean | null) => void>();
  const target = {
    id: id(1),
    kind: "draft",
    digest: "a".repeat(64),
    bundle: {
      repositoryId,
      sandboxProvider: setup.provider,
      agent: { provider: "codex", model: "model-0", effort: null },
      stages: Array.from({ length: runtimes }, (_, index) => ({
        id: id(10 + index),
        name: `Stage ${index}`,
        ...(index ? { agent: { provider: "codex", model: `model-${index}`, effort: null } } : {}),
      })),
    },
  } as unknown as FactoryEditorDocument;
  const view = render(
    <FactoryCapabilityProbe
      canManage
      connectionRevision={setup.revision}
      definitionEndpoint="/capability-check"
      onCurrentChange={reported}
      repositories={[{ id: repositoryId, fullName: "acme/app", isArchived: false }]}
      sandboxConnected
      setFlashMessage={() => undefined}
      target={target}
      workspaceId="w"
    />,
  );
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
  const shown = view.container.textContent ?? "";
  view.unmount();
  return { current: reported.mock.lastCall?.[0], outdated: shown.split(outdated).length - 1 };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const provider = fc.constantFrom(...SANDBOX_PROVIDERS);
const revision = fc.constantFrom("connection-1", "connection-2", null);

// Fix: 97823440 (#939)
it.each([
  ["one runtime", 1],
  ["several runtimes", 3],
] as const)(
  "shows a passed check of %s as current exactly when its provider and connection are the present ones",
  async (_shape, runtimes) => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ provider, revision: fc.option(revision, { nil: undefined, freq: 8 }) }),
        fc.record({ provider, revision }),
        async (setup, other) => {
          const connected = { ...setup, revision: "connection-1" };
          // The present connection, each kind of replacement, and an arbitrary pair.
          const cases = [
            { setup: connected, check: connected, current: true },
            { setup: connected, check: { ...connected, revision: "replaced" }, current: false },
            {
              setup: connected,
              check: {
                ...connected,
                provider: SANDBOX_PROVIDERS.find((name) => name !== setup.provider) ?? "",
              },
              current: false,
            },
            {
              setup,
              check: other,
              current:
                Boolean(setup.revision) &&
                setup.revision === other.revision &&
                setup.provider === other.provider,
            },
          ];
          for (const { setup, check, current } of cases)
            expect(await probe(setup, check, runtimes)).toEqual({
              current,
              outdated: current ? 0 : runtimes,
            });
        },
      ),
      { numRuns: 12 },
    );
  },
);
