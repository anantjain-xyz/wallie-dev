import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION } from "@/lib/factory-definitions/schema";

import { loadScorerDetail } from "./scorer-pages-data";

const mocks = vi.hoisted(() => ({
  listFactoryScorerRevisions: vi.fn(),
  listFactoryScorerRevisionsByIds: vi.fn(),
  readFactoryScorer: vi.fn(),
  readFactoryScorerRevision: vi.fn(),
  readVerifiedFactoryDefinition: vi.fn(),
  selectCurrentFactoryActivation: vi.fn(),
  selectStoredFactoryDefinition: vi.fn(),
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadWorkspaceFactoryOptions: vi.fn(),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: vi.fn(),
  loadAuthenticatedWorkspaceContext: vi.fn(),
}));
vi.mock("@/lib/factory-definitions/storage", () => mocks);
vi.mock("@/lib/factory-definitions/stored-definition", () => mocks);
vi.mock("@/lib/factory-scorers/service", () => mocks);

const SCORER = { id: "scorer", name: "Quality", paused: false };
const scope = {
  factory: { id: "factory" },
  supabase: {},
  workspaceId: "workspace",
} as unknown as Parameters<typeof loadScorerDetail>[0];
const revision = (number: number) => ({
  id: `revision-${number}`,
  revision_number: number,
  scorer_id: SCORER.id,
});

/** Where the read of the release and its pins can break. */
const FAILURES = [
  "activation answers an error",
  "activation read throws",
  "definition answers an error",
  "definition read throws",
  "definition is not valid",
  "pin lookup throws",
] as const;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("scorer detail data invariants", () => {
  // Fix: 57e4fd1e (#984)
  it("loads the scorer, its history and the opened revision when any step of reading the release fails, and marks only the release unavailable", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.constantFrom(...FAILURES), { freq: 6 }),
        fc.integer({ max: 5, min: 1 }),
        fc.option(fc.integer({ max: 5, min: 1 })),
        fc.option(fc.integer({ max: 5, min: 1 })),
        fc.boolean(),
        async (failure, count, pinned, opened, older) => {
          const revisions = Array.from({ length: count }, (_, index) => revision(count - index));
          const failing = (step: string) => failure === step;
          mocks.readFactoryScorer.mockResolvedValue(SCORER);
          mocks.listFactoryScorerRevisions.mockResolvedValue({
            nextBeforeRevisionNumber: null,
            revisions,
          });
          mocks.readFactoryScorerRevision.mockImplementation(
            async (_client: unknown, { revisionId }: { revisionId: string }) =>
              revisions.find(({ id }) => id === revisionId) ?? null,
          );
          mocks.selectCurrentFactoryActivation.mockImplementation(async () => {
            if (failing("activation read throws")) throw new TypeError("fetch failed");
            return failing("activation answers an error")
              ? { data: null, error: { code: "57014" } }
              : { data: { activation_number: 7, revision_id: "definition" }, error: null };
          });
          mocks.selectStoredFactoryDefinition.mockImplementation(async () => {
            if (failing("definition read throws")) throw new TypeError("fetch failed");
            return failing("definition answers an error")
              ? { data: null, error: { code: "57014" } }
              : { data: { canonical_digest: "digest", definition_json: "{}" }, error: null };
          });
          const pins = revisions.filter(({ revision_number }) => revision_number === pinned);
          mocks.readVerifiedFactoryDefinition.mockReturnValue(
            failing("definition is not valid")
              ? null
              : {
                  schemaVersion: FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
                  scorerRevisionIds: pins.map(({ id }) => id),
                },
          );
          mocks.listFactoryScorerRevisionsByIds.mockImplementation(async () => {
            if (failing("pin lookup throws")) throw new Error("timeout");
            return pins;
          });

          const known = opened !== null && opened <= count;
          const detail = await loadScorerDetail(scope, {
            before: older ? count + 1 : undefined,
            revisionId: known ? `revision-${opened}` : undefined,
            scorerId: SCORER.id,
          });

          const release = failure === null && pins.length ? pins[0]! : null;
          expect(detail).toMatchObject({
            inRelease: release && { id: release.id, revision_number: release.revision_number },
            latest: revision(count),
            releaseUnavailable: failure !== null,
            revisions,
            scorer: SCORER,
            selected: known ? revision(opened) : (release ?? revision(count)),
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
