import "server-only";

import { readFactoryImprovementAdoption } from "@/lib/factory-proposals/adoption-server";
import type { FactoryImprovementAdoption } from "@/lib/factory-proposals/adoption-contracts";
import type { FactoryImprovementOutcomes } from "@/lib/factory-proposals/outcome-contracts";
import { readFactoryImprovementOutcomes } from "@/lib/factory-proposals/outcome-server";
import type { FactoryImprovementPublication } from "@/lib/factory-proposals/publication-contracts";
import { readFactoryImprovementPublication } from "@/lib/factory-proposals/publication-server";
import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";
import { readFactoryImprovementValidation } from "@/lib/factory-proposals/validation-server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import type { ActiveRelease } from "./improvement-lifecycle";
import type { loadImprovementScope } from "./improvement-scope";

type Scope = NonNullable<Awaited<ReturnType<typeof loadImprovementScope>>>;

export type SuiteLabel = { suiteId: string; name: string };

/**
 * Every receipt the lifecycle needs, read once for the page. `null` means the
 * record does not exist; `undefined` means it could not be read or the viewer
 * may not read it.
 */
export type ImprovementReceipts = {
  validation: FactoryImprovementValidationReceipt | null | undefined;
  publication: FactoryImprovementPublication | null | undefined;
  adoption: FactoryImprovementAdoption | null | undefined;
  outcomes: FactoryImprovementOutcomes | null | undefined;
  activeRelease: ActiveRelease | null | undefined;
  suites: ReadonlyMap<string, SuiteLabel>;
};

const settled = <T>(result: PromiseSettledResult<T>) =>
  result.status === "fulfilled" ? result.value : undefined;

export async function loadImprovementReceipts(
  scope: Scope,
  proposalId: string,
  proposalRevisionId: string,
): Promise<ImprovementReceipts> {
  if (!scope.factory.canManage) {
    return {
      validation: undefined,
      publication: undefined,
      adoption: undefined,
      outcomes: undefined,
      activeRelease: undefined,
      suites: new Map(),
    };
  }
  const privilegedScope = () => ({
    client: createSupabaseAdminClient(),
    workspaceId: scope.workspaceId,
    factoryId: scope.factoryId,
    actorUserId: scope.actorUserId,
    proposalId,
    proposalRevisionId,
    signal: AbortSignal.timeout(10_000),
  });
  const [validation, publication, adoption, head] = await Promise.allSettled([
    readFactoryImprovementValidation(privilegedScope()),
    readFactoryImprovementPublication(privilegedScope()),
    readFactoryImprovementAdoption(privilegedScope()),
    scope.supabase
      .from("factory_definition_activations")
      .select(
        "activation_number, revision_id, factory_definition_revisions!factory_definition_activation_workspace_id_factory_id_revi_fkey(canonical_digest)",
      )
      .eq("workspace_id", scope.workspaceId)
      .eq("factory_id", scope.factoryId)
      .order("activation_number", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const adopted = settled(adoption);
  const outcomes = adopted
    ? await readFactoryImprovementOutcomes(privilegedScope())
        .then((value) => (value?.adoptionId === adopted.id ? value : undefined))
        .catch(() => undefined)
    : adopted;

  const headRow = settled(head);
  const headDigest = headRow?.data?.factory_definition_revisions?.canonical_digest;
  const activeRelease =
    !headRow || headRow.error
      ? undefined
      : headRow.data && headDigest
        ? {
            activationNumber: headRow.data.activation_number,
            revisionId: headRow.data.revision_id,
            digest: headDigest,
          }
        : null;

  const validationReceipt = settled(validation);
  const publicationReceipt = settled(publication);
  const comparisons = [
    validationReceipt?.targeted,
    validationReceipt?.holdout,
    publicationReceipt?.comparisons.targeted,
    publicationReceipt?.comparisons.holdout,
    adopted?.comparisons.targeted,
    adopted?.comparisons.holdout,
  ];
  const suiteRevisionIds = [
    ...new Set(comparisons.flatMap((comparison) => comparison?.suiteRevisionId ?? [])),
  ];
  const suites = suiteRevisionIds.length
    ? (
        await scope.supabase // eslint-disable-line wallie-supabase/no-ignored-query-error -- frozen: a read error is shown as no rows
          .from("factory_benchmark_suite_revisions")
          .select("id, suite_id, name")
          .eq("workspace_id", scope.workspaceId)
          .eq("factory_id", scope.factoryId)
          .in("id", suiteRevisionIds)
      ).data
    : null;

  return {
    validation: validationReceipt,
    publication: publicationReceipt,
    adoption: adopted,
    outcomes,
    activeRelease,
    suites: new Map(
      (suites ?? []).map(({ id, suite_id, name }) => [id, { suiteId: suite_id, name }]),
    ),
  };
}
