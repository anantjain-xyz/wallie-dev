// @vitest-environment jsdom

import { cleanup } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_REPOSITORIES_CHANGED_EVENT,
  type SessionRepositoriesChangedDetail,
} from "@/features/sessions/session-repository-cache-events";
import { modelRoutingPolicySchema } from "@/lib/model-routing/contracts";
import type { RoutingDraftEvidence } from "@/lib/model-routing/draft-contracts";

import {
  editRules,
  factoryServer,
  id,
  openEditor,
  press,
  receiptOf,
  record,
  reply,
  source,
  workspaceId,
} from "./definition-editor.fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/definition",
  useRouter: () => ({ push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const constraints = {
  qualityFloorBps: 8_000,
  minResolvedTrials: 5,
  maxMeanCostUsd: null,
  maxLatencyMs: null,
  minConfidenceBps: null,
};
const routedSource = {
  ...source,
  modelRouting: modelRoutingPolicySchema.parse({
    version: 1,
    taskClasses: [{ id: id(70), slug: "plan", name: "Planning" }],
    rules: [
      {
        id: id(71),
        taskClassId: id(70),
        configuration: {
          agentId: id(72),
          definitionRevisionId: id(73),
          experimentId: id(74),
          qualificationId: id(75),
          modelKey: "openai/gpt-5.5",
          harness: "codex",
          workerRuntime: "node",
        },
        constraints,
        onUnavailable: { kind: "escalate" },
      },
    ],
    onUnmatched: { kind: "escalate" },
  }),
};
const receipt: RoutingDraftEvidence = {
  version: 1,
  experimentId: id(74),
  candidateKey: "a".repeat(64),
  suite: { id: id(78), revisionId: id(79), purpose: "holdout", name: "Delivery suite" },
  scorerRevisionId: id(80),
  scorerName: "Delivery scorer",
  taskClassName: "Planning",
  definitionDigest: "c".repeat(64),
  replayPolicyRevisionId: id(81),
  replayPolicyDigest: "b".repeat(64),
  ruleId: id(71),
  capturedAt: "2026-11-15T20:00:00Z",
  qualityPassRateBps: 9_000,
  resolvedTrials: 12,
  measuredMeanCostUsd: "0.08",
  constraints,
  p95WallLatencyMs: null,
  isRecommended: true,
};

type Server = ReturnType<typeof factoryServer>;
type Operation = {
  operation: string;
  /** Bring the factory and the editor to where the write is offered. */
  prepare: (server: Server) => Promise<void>;
  /** The buttons that send the write; the last one sends it. */
  buttons: string[];
};
function released(server: Server) {
  server.activate(record(7, "revision", { ...source, operatingRulesMd: "Earlier rule." }));
  server.activate(record(5, "revision"));
}
const activations: Operation[] = [
  {
    operation: "publish",
    async prepare(server) {
      released(server);
      server.saveDraft(record(6, "draft", { ...source, operatingRulesMd: "Next rule." }));
      await openEditor();
    },
    buttons: ["Review publication", "Publish draft"],
  },
  {
    operation: "routing activation",
    async prepare(server) {
      released(server);
      server.saveDraft(record(6, "draft", routedSource, { routingDraftReceipts: [receipt] }));
      await openEditor();
    },
    buttons: ["Review routing rollout", "Activate routing for new sessions"],
  },
  {
    operation: "rollback",
    async prepare(server) {
      released(server);
      await openEditor();
      await press(/^Release #1,/);
    },
    buttons: ["Roll back to this revision", "Roll back"],
  },
];
const operations: Operation[] = [
  ...activations,
  {
    operation: "save",
    async prepare(server) {
      released(server);
      await openEditor();
      editRules("Mine.");
    },
    buttons: ["Save draft"],
  },
  {
    operation: "pipeline creation",
    async prepare(server) {
      server.snapshot.setup = {
        repositories: [{ id: id(3), fullName: "acme/project" }],
        hasPipeline: false,
        pipelineAvailable: false,
        enabledSandboxProviders: ["vercel"],
      };
      await openEditor();
    },
    buttons: ["Create pipeline"],
  },
];

/** Send the write through every control still offered for it. */
async function send(buttons: string[]) {
  if (await press(buttons.at(-1)!)) return;
  for (const button of buttons) await press(button);
}

const rejections = [400, 401, 403, 404, 413, 415, 422];
/** What a write answers when nobody can tell from it whether the write was applied. */
const unclear = fc.oneof(
  fc.constant("lost" as const),
  fc.constant("garbled" as const),
  fc.record({ status: fc.constantFrom(408, 429, 500, 502, 503, 504), envelope: fc.boolean() }),
  fc.record({ status: fc.constantFrom(...rejections, 409), envelope: fc.constant(false) }),
);
type Unclear = typeof unclear extends fc.Arbitrary<infer Value> ? Value : never;
function answer(outcome: Unclear) {
  if (outcome === "lost") throw new TypeError("Failed to fetch");
  if (outcome === "garbled") return reply({});
  return reply(outcome.envelope ? { error: "Failed." } : "<html>", outcome.status);
}

describe("definition editor writes", () => {
  // Fix: 8d9f7b58 (#932)
  it.each(operations.map((each) => [each.operation, each] as const))(
    "sends no second %s after an unclear answer until the current definition was read",
    async (_operation, { prepare, buttons }) => {
      await fc.assert(
        fc.asyncProperty(
          unclear,
          fc.boolean(),
          fc.nat({ max: 1 }),
          async (outcome, commits, reads) => {
            const server = factoryServer();
            await prepare(server);
            server.onWrite = (_body, commit) => {
              if (commits) commit();
              return answer(outcome);
            };
            await send(buttons);
            expect(server.writes).toHaveLength(1);
            await send(buttons);
            server.onRead = () => 503;
            for (let read = 0; read < reads; read += 1) {
              expect(await press("Check change status")).toBe(true);
              await send(buttons);
            }
            expect(server.writes, JSON.stringify(outcome)).toHaveLength(1);
            cleanup();
          },
        ),
        {
          numRuns: 5,
          examples: [
            ["lost", true, 1],
            [{ status: 504, envelope: true }, false, 0],
          ],
        },
      );
    },
  );

  // Fix: 8d9f7b58 (#932)
  it.each(operations.map((each) => [each.operation, each] as const))(
    "sends no second %s after an accepted one whose result could not be read back",
    async (_operation, { prepare, buttons }) => {
      for (const failure of [401, 404, 500, 503]) {
        const server = factoryServer();
        await prepare(server);
        server.onWrite = (_body, commit) => {
          server.onRead = () => failure;
          return reply(commit());
        };
        await send(buttons);
        await send(buttons);
        await press("Check change status");
        await send(buttons);
        expect(server.writes, `reads answer ${failure}`).toHaveLength(1);
        cleanup();
      }
    },
  );

  // Fix: 8d9f7b58 (#932)
  it.each(operations.map((each) => [each.operation, each] as const))(
    "offers the %s again after every explicit rejection",
    async (_operation, { prepare, buttons }) => {
      const server = factoryServer();
      await prepare(server);
      for (const [attempt, status] of rejections.entries()) {
        server.onWrite = () => reply({ error: "Refused." }, status);
        await send(buttons);
        expect(server.writes, `after ${status}`).toHaveLength(attempt + 1);
      }
    },
  );

  // Fix: 538797f9 (#740)
  it.each(activations.map((each) => [each.operation, each] as const))(
    "announces changed session repositories for the workspace once per %s it confirmed by reading the release back, before saying so, and never for a rejected one",
    async (_operation, { prepare, buttons }) => {
      const succeeded =
        /(published|activated|selected revision) for new sessions\.|in shadow mode|as release #3/;
      const page = () => document.body.textContent ?? "";
      const announced: { workspaceId: string; reported: boolean }[] = [];
      const listen = (event: Event) =>
        announced.push({
          ...(event as CustomEvent<SessionRepositoriesChangedDetail>).detail,
          reported: succeeded.test(page()),
        });
      window.addEventListener(SESSION_REPOSITORIES_CHANGED_EVENT, listen);
      try {
        await fc.assert(
          fc.asyncProperty(
            fc.array(fc.constantFrom(...rejections, 409), { maxLength: 2 }),
            fc.constantFrom("lost" as const, "receipt" as const),
            async (refusals, last) => {
              announced.length = 0;
              const server = factoryServer();
              await prepare(server);
              for (const status of refusals) {
                server.onWrite = () => reply({ error: "Refused." }, status);
                await send(buttons);
                // A conflict locks the editor until it has read the definition again.
                if (status === 409) await press("Reload definition");
              }
              expect(announced).toEqual([]);
              expect(page()).not.toMatch(succeeded);
              server.onWrite = (_body, commit) => {
                const accepted = commit();
                return last === "receipt" ? reply(accepted) : answer("lost");
              };
              await send(buttons);
              if (last === "lost") await press("Check change status");
              expect(page()).toMatch(succeeded);
              expect(announced).toEqual([{ workspaceId, reported: false }]);
              cleanup();
            },
          ),
          {
            numRuns: 4,
            examples: [
              [[], "receipt"],
              [[403, 409], "lost"],
            ],
          },
        );
      } finally {
        window.removeEventListener(SESSION_REPOSITORIES_CHANGED_EVENT, listen);
      }
    },
  );

  // Fix: 8d9f7b58 (#932)
  it("reports a rollback only when the release right after the expected one is that rollback, whatever revisions the history repeats", async () => {
    const revision = fc.constantFrom(5, 6, 7);
    await fc.assert(
      fc.asyncProperty(
        fc.array(revision, { maxLength: 2 }),
        fc.oneof(
          fc.constantFrom("lost" as const, "receipt" as const),
          fc.record({ receiptOf: fc.nat({ max: 7 }) }),
        ),
        fc.array(revision, { maxLength: 2 }),
        async (between, outcome, later) => {
          const server = factoryServer();
          // Release 1 is rolled back to; its revision may have been released again since.
          for (const number of [5, ...between, 6])
            server.activate(
              record(number, "revision", { ...source, operatingRulesMd: `${number}` }),
            );
          await openEditor();
          await press(/^Release #1,/);
          const commits = outcome === "receipt";
          server.onWrite = (_body, commit) => {
            const accepted = commits ? commit() : null;
            // Another operator releases something else first when this write was not applied.
            for (const number of commits ? later : [7, ...later, 5])
              server.activate(
                record(number, "revision", { ...source, operatingRulesMd: `${number}` }),
              );
            if (outcome === "lost") throw new TypeError("Failed to fetch");
            if (typeof outcome === "string") return reply(accepted);
            // The receipt of any other release, oldest first.
            const others = server.releases.toReversed();
            return reply({ activation: receiptOf(others[outcome.receiptOf % others.length]) });
          };
          await send(["Roll back to this revision", "Roll back"]);
          expect(server.writes).toHaveLength(1);
          const reported = () =>
            /Rolled back to|Rollback recorded|revision was restored/.test(
              document.body.textContent ?? "",
            );
          expect(reported(), "after the answer").toBe(commits);
          if (!commits) {
            expect(await press("Check change status")).toBe(true);
            expect(reported(), "after the check").toBe(false);
          }
          cleanup();
        },
      ),
      {
        numRuns: 8,
        examples: [
          // The releases are 5, 6, 7, 5: the first is the one rolled back to, the third the
          // one that came right after the expected one.
          [[], { receiptOf: 0 }, []],
          [[], { receiptOf: 2 }, []],
          [[], { receiptOf: 3 }, []],
          [[5], "lost", []],
          [[], "receipt", [5]],
        ],
      },
    );
  });
});
