import { notFound } from "next/navigation";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import { FactoryDefinitionEditor } from "@/features/factory-definition/definition-editor";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { loadFactoryDefinitionRepositories } from "@/lib/factory-definitions/authority";
import {
  factoryContextHandoffKeys,
  parseFactoryContextHandoff,
  type FactoryContextHandoffQuery,
} from "@/lib/factory-definitions/context-handoff";
import { selectFactory } from "@/lib/factory-definitions/storage";

const idSchema = z
  .string()
  .uuid()
  .transform((id) => id.toLowerCase());
const nonnegativeActivationNumberSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .transform(Number)
  .pipe(z.number().int().safe().nonnegative());
const activationNumberSchema = nonnegativeActivationNumberSchema.pipe(z.number().positive());
const selectionSchema = z.union([
  z.object({ draft: idSchema, reviewActivation: nonnegativeActivationNumberSchema }).strict(),
  z.object({ draft: idSchema, capabilityRepository: idSchema }).strict(),
  z.object({ revision: idSchema, capabilityRepository: idSchema }).strict(),
  z
    .object({
      revision: idSchema,
      activation: activationNumberSchema.optional(),
      restoreFrom: activationNumberSchema.optional(),
      test: z.string().uuid().optional(),
    })
    .strict()
    .refine(
      ({ activation, restoreFrom }) =>
        restoreFrom === undefined || (activation !== undefined && restoreFrom - 1 === activation),
    ),
  z.object({ draft: idSchema, test: z.string().uuid().optional() }).strict(),
]);

const FACTORY_DEFINITION_RESET_PARAMS = [
  "revision",
  "activation",
  "restoreFrom",
  "draft",
  "test",
  "reviewActivation",
  "capabilityRepository",
  "implementationAgent",
  "scorerRevision",
  ...factoryContextHandoffKeys,
] as const;

export default scopeFactoryIndex(FactoryDefinitionPage, {
  picker: "guarded",
  resetParams: FACTORY_DEFINITION_RESET_PARAMS,
  route: "definition",
  title: "Runtime & Releases",
});

async function FactoryDefinitionPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<
    {
      factory?: string | string[];
      implementationAgent?: string | string[];
      scorerRevision?: string | string[];
      revision?: string | string[];
      activation?: string | string[];
      restoreFrom?: string | string[];
      draft?: string | string[];
      test?: string | string[];
      reviewActivation?: string | string[];
      capabilityRepository?: string | string[];
    } & FactoryContextHandoffQuery
  >;
}) {
  const { workspaceSlug } = await params;
  const [{ currentMember, supabase, workspace }, factories, query] = await Promise.all([
    loadAuthenticatedWorkspaceContext(workspaceSlug),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
    searchParams,
  ]);
  if (!isWorkspaceOperator(currentMember)) {
    notFound();
  }
  const activeFactories = factories.filter(({ status }) => status === "active");
  const {
    factory: factoryQuery,
    implementationAgent,
    scorerRevision,
    contextSource,
    contextRevision,
    ...target
  } = query;
  const factoryId = idSchema.optional().safeParse(factoryQuery);
  if (!factoryId.success)
    return (
      <FactoryUnavailable
        actions={
          <FactorySelector
            factories={activeFactories}
            resetParams={FACTORY_DEFINITION_RESET_PARAMS}
            selectedValue="unavailable"
          />
        }
        title="Runtime & Releases"
        workspaceSlug={workspaceSlug}
      />
    );
  const selection = selectionSchema.safeParse(target);
  const settingsHandoff =
    target.reviewActivation !== undefined || target.capabilityRepository !== undefined;
  if (
    ((settingsHandoff || target.activation !== undefined || target.restoreFrom !== undefined) &&
      !selection.success) ||
    (settingsHandoff && !factoryId.data)
  )
    notFound();
  const { data: factory, error } = await selectFactory(supabase, workspace.id, factoryId.data);
  if (error) throw error;
  if (!factory)
    return (
      <FactoryUnavailable
        actions={
          <FactorySelector
            factories={activeFactories}
            resetParams={FACTORY_DEFINITION_RESET_PARAMS}
            selectedValue="unavailable"
          />
        }
        title="Runtime & Releases"
        workspaceSlug={workspaceSlug}
      />
    );

  const prompt = idSchema.safeParse(implementationAgent);
  const requestedScorer = selection.success ? undefined : idSchema.safeParse(scorerRevision).data;
  const requestedContext =
    !selection.success &&
    factoryId.data &&
    (contextSource !== undefined || contextRevision !== undefined)
      ? parseFactoryContextHandoff({ contextSource, contextRevision })
      : null;
  const [repositories, scorer, { data: agent, error: agentError }] = await Promise.all([
    loadFactoryDefinitionRepositories(supabase, workspace.id, factory.id),
    requestedScorer
      ? supabase
          .from("factory_scorer_revisions")
          .select("id")
          .match({ workspace_id: workspace.id, factory_id: factory.id, id: requestedScorer })
          .maybeSingle()
      : null,
    prompt.success && !selection.success
      ? supabase
          .from("factory_agent_prompt_revisions")
          .select("id, agent_id")
          .eq("workspace_id", workspace.id)
          .eq("factory_id", factory.id)
          .eq("id", prompt.data)
          .maybeSingle()
      : { data: null, error: null },
  ]);
  if (agentError) throw agentError;
  if (scorer?.error) throw scorer.error;
  if (implementationAgent !== undefined && !agent && !selection.success) notFound();
  if (scorerRevision !== undefined && !selection.success && !scorer?.data) {
    notFound();
  }

  const definitionKey = `${factory.id}:${agent?.id ?? ""}:${requestedScorer ?? ""}`;
  return (
    <FactoryDefinitionEditor
      key={definitionKey}
      factoryId={factory.id}
      factoryName={factory.name}
      factorySelection={{
        factories: activeFactories,
        resetParams: FACTORY_DEFINITION_RESET_PARAMS,
        selectedValue: factory.id,
      }}
      initialAgent={agent ? { agentId: agent.agent_id, promptRevisionId: agent.id } : undefined}
      initialScorerRevisionId={requestedScorer}
      recoveryKey={`${workspace.id}:${currentMember.id}:${definitionKey}`}
      contextProposal={requestedContext?.success ? requestedContext.data : undefined}
      invalidContextProposal={requestedContext?.success === false}
      repositories={repositories
        .map(({ id, full_name }) => ({ id, fullName: full_name, isArchived: false }))
        .sort((left, right) => left.fullName.localeCompare(right.fullName))}
      selection={selection.success ? selection.data : null}
      workspaceId={workspace.id}
      workspaceSlug={workspace.slug}
    />
  );
}
