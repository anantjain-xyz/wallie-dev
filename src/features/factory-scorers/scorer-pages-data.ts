import "server-only";

import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import {
  activeFactoryOptions,
  resolveFactorySelection,
} from "@/features/factories/factory-selection";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION } from "@/lib/factory-definitions/schema";
import {
  selectCurrentFactoryActivation,
  selectStoredFactoryDefinition,
} from "@/lib/factory-definitions/storage";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import {
  listFactoryScorerRevisions,
  listFactoryScorerRevisionsByIds,
  readFactoryScorer,
  readFactoryScorerRevision,
} from "@/lib/factory-scorers/service";

export async function loadScorerPageScope(
  workspaceSlug: string,
  factoryQuery?: string | string[],
  exactDetail = false,
) {
  const [{ currentMember, supabase, workspace }, visible] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const factories = activeFactoryOptions(visible);
  const selected = resolveFactorySelection(
    exactDetail && typeof factoryQuery === "string" ? visible : factories,
    factoryQuery ?? factories.find(({ isDefault }) => isDefault)?.id ?? factories[0]?.id,
  );
  if (selected.kind !== "factory") return null;
  const { factory } = selected;
  return {
    factories,
    factory,
    workspaceId: workspace.id,
    supabase,
    canEdit: factory.status === "active" && factory.canManage === true,
    canBind: factory.status === "active" && isWorkspaceOperator(currentMember),
  };
}

type Scope = NonNullable<Awaited<ReturnType<typeof loadScorerPageScope>>>;

export async function readScorerRevisionOwner(
  { supabase, workspaceId, factory }: Scope,
  revisionId: string,
) {
  const { data, error } = await supabase
    .from("factory_scorer_revisions")
    .select("scorer_id")
    .eq("workspace_id", workspaceId)
    .eq("factory_id", factory.id)
    .eq("id", revisionId)
    .maybeSingle();
  if (error) throw error;
  return data?.scorer_id ?? null;
}

/** The release in force (its activation number) and the scorer revisions it pins. */
async function readActiveScorerPins({ supabase, workspaceId, factory }: Scope) {
  const none = { activationNumber: null, revisionIds: [] as readonly string[] };
  const activation = await selectCurrentFactoryActivation(supabase, workspaceId, factory.id);
  if (activation.error) throw activation.error;
  if (!activation.data) return none;
  const revision = await selectStoredFactoryDefinition(supabase, workspaceId, factory.id, {
    kind: "revision",
    id: activation.data.revision_id,
  });
  if (revision.error) throw revision.error;
  if (!revision.data) return none;
  const bundle = readVerifiedFactoryDefinition(
    revision.data.definition_json,
    revision.data.canonical_digest,
  );
  if (!bundle) throw new Error("The active factory definition is invalid.");
  return {
    activationNumber: activation.data.activation_number,
    revisionIds:
      bundle.schemaVersion === FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION
        ? bundle.scorerRevisionIds
        : [],
  };
}

export type PinnedScorerRevision = { id: string; revision_number: number };

/** For each scorer, the newest of its revisions the release pins. */
function pinnedByScorer(
  rows: readonly { id: string; scorer_id: string; revision_number: number }[],
) {
  const pinned = new Map<string, PinnedScorerRevision>();
  for (const { id, scorer_id, revision_number } of rows) {
    const current = pinned.get(scorer_id);
    if (!current || revision_number > current.revision_number)
      pinned.set(scorer_id, { id, revision_number });
  }
  return pinned;
}

/**
 * Release status for a page of directory rows. Fails soft: when the release
 * cannot be read the rows render without a status.
 */
export async function loadScorerReleaseState(scope: Scope, scorerIds: readonly string[]) {
  try {
    const { activationNumber, revisionIds } = await readActiveScorerPins(scope);
    const rows = await listFactoryScorerRevisionsByIds(scope.supabase, {
      workspaceId: scope.workspaceId,
      factoryId: scope.factory.id,
      revisionIds,
      scorerIds,
    });
    return { activationNumber, pinned: pinnedByScorer(rows) };
  } catch {
    return null;
  }
}

/**
 * The revision a save just created, for the notice that follows it. Read by id, so the
 * notice does not depend on the history page; null when it is not this scorer's revision
 * or cannot be read, and the page then opens without the notice.
 */
export async function readSavedScorerRevision(
  { supabase, workspaceId, factory }: Scope,
  { scorerId, revisionId }: { scorerId: string; revisionId: string },
): Promise<PinnedScorerRevision | null> {
  const [row] = await listFactoryScorerRevisionsByIds(supabase, {
    workspaceId,
    factoryId: factory.id,
    revisionIds: [revisionId],
    scorerIds: [scorerId],
  }).catch(() => []);
  return row ? { id: row.id, revision_number: row.revision_number } : null;
}

export async function loadScorerDetail(
  scope: Scope,
  { scorerId, revisionId, before }: { scorerId: string; revisionId?: string; before?: number },
) {
  const { supabase, workspaceId, factory } = scope;
  const key = { workspaceId, factoryId: factory.id, scorerId };
  // The release is read soft: when it cannot be read the page still opens, so its pause
  // control stays in reach, and it says the release status is unavailable.
  const [scorer, page, firstPage, exactRevision, release] = await Promise.all([
    readFactoryScorer(supabase, key),
    listFactoryScorerRevisions(supabase, { ...key, beforeRevisionNumber: before, limit: 20 }),
    before ? listFactoryScorerRevisions(supabase, { ...key, limit: 1 }) : null,
    revisionId ? readFactoryScorerRevision(supabase, { ...key, revisionId }) : null,
    readActiveScorerPins(scope).catch(() => null),
  ]);
  const newest = (firstPage ?? page).revisions[0];
  if (!scorer || !newest) return null;
  const [latest, pins] = await Promise.all([
    readFactoryScorerRevision(supabase, { ...key, revisionId: newest.id }),
    release
      ? listFactoryScorerRevisionsByIds(supabase, {
          workspaceId,
          factoryId: factory.id,
          revisionIds: release.revisionIds,
          scorerIds: [scorerId],
        }).catch(() => null)
      : null,
  ]);
  if (!latest) return null;
  const releaseUnavailable = !release || !pins;
  const inRelease = pins ? (pinnedByScorer(pins).get(scorerId) ?? null) : null;
  // Without an exact revision the page opens on the one the release pins, else the latest.
  // Opening on the pinned one is a convenience: if it cannot be read the page opens on
  // the latest, which loaded, and still says which revision the release pins.
  const selected = revisionId
    ? exactRevision
    : inRelease && inRelease.id !== latest.id
      ? ((await readFactoryScorerRevision(supabase, { ...key, revisionId: inRelease.id }).catch(
          () => {
            console.error("[factory-scorers] could not load the revision the release pins");
            return null;
          },
        )) ?? latest)
      : latest;
  if (!selected) return null;
  return {
    scorer,
    ...page,
    latest,
    selected,
    inRelease,
    activationNumber: releaseUnavailable ? null : release.activationNumber,
    activePins: releaseUnavailable ? [] : release.revisionIds,
    releaseUnavailable,
  };
}
