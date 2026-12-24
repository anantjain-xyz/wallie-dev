import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { MemoryPageView } from "@/features/factory-content/memory-page-view";
import { loadMemoryPage, parseMemoryQuery } from "@/features/factory-content/content-data";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { loadGovernanceScope } from "@/features/factory-governance/governance-data";
import { workspaceMemoryPath } from "@/lib/routes";

const MEMORY_FACTORY_RESET_PARAMS = [
  "memory",
  "revision",
  "decision",
  "proposal",
  "version",
  "q",
  "before",
] as const;

async function MemoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, { factory, ...rawQuery }] = await Promise.all([params, searchParams]);
  const [scope, factories] = await Promise.all([
    loadGovernanceScope(workspaceSlug, factory),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  const managedFactories = factories.filter(({ canManage }) => canManage);
  const availableFactory = managedFactories[0];
  if (!scope)
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <PageHeader
          actions={
            availableFactory && (
              <FactorySelector
                factories={managedFactories}
                resetParams={MEMORY_FACTORY_RESET_PARAMS}
                selectedValue="unavailable"
              />
            )
          }
          actionsRightOnDesktop
          title="Memory"
        />
        <section aria-labelledby="memory-unavailable" className="ui-sheet space-y-3 p-4 sm:p-5">
          <h2 className="type-label" id="memory-unavailable">
            Factory memory unavailable
          </h2>
          <p className="type-secondary text-muted">
            Memory requires factory manager access.{" "}
            {availableFactory
              ? "Choose a factory you manage."
              : "Ask a workspace admin for access if you need to review memory."}
          </p>
          {availableFactory && (
            <ButtonLink
              className="ui-button"
              href={workspaceMemoryPath(workspaceSlug, { factory: availableFactory.id })}
            >
              Open available memory
            </ButtonLink>
          )}
        </section>
      </PageContainer>
    );
  const parsed = parseMemoryQuery(rawQuery);
  const data = parsed.success ? await loadMemoryPage(scope, parsed.data) : null;
  return (
    <MemoryPageView
      data={data}
      factorySelector={
        <FactorySelector
          factories={managedFactories}
          resetParams={MEMORY_FACTORY_RESET_PARAMS}
          selectedValue={scope.factory.id}
        />
      }
      query={parsed.success ? parsed.data : {}}
      scope={scope}
    />
  );
}

export default scopeFactoryIndex(MemoryPage, {
  async archivedEvidence({ search, workspaceSlug }) {
    const { factory, ...raw } = search;
    const parsed = parseMemoryQuery(raw);
    if (!parsed.success) return null;
    const { memory, revision, decision, before, proposal, version } = parsed.data;
    if (!memory || (decision && !revision) || proposal || version) return null;
    const scope = await loadGovernanceScope(workspaceSlug, factory, true);
    if (!scope) return null;
    const query = { memory, revision, decision, before };
    const data = await loadMemoryPage(scope, query);
    if (
      !data.detail ||
      (revision && !data.detail.revision) ||
      (decision && !data.detail.requestedDecision)
    )
      return null;
    return <MemoryPageView data={data} query={query} scope={scope} />;
  },
  route: "memory",
  title: "Memory",
  resetParams: MEMORY_FACTORY_RESET_PARAMS,
});
