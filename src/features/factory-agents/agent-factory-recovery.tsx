import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { workspaceAgentsPath } from "@/lib/routes";

export function AgentFactoryRecovery({
  choose,
  factories,
  workspaceSlug,
}: {
  choose: boolean;
  factories: readonly FactorySelectionOption[];
  workspaceSlug: string;
}) {
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader title="Agents" />
      <section className="ui-sheet space-y-3 p-4 sm:p-5">
        <h2 className="font-semibold text-foreground">
          {choose ? "Choose a factory" : "Factory unavailable"}
        </h2>
        {factories.length ? (
          <>
            {!choose && (
              <p className="type-secondary text-muted">
                Choose another factory to view its agents.
              </p>
            )}
            <ul className="flex flex-wrap gap-2">
              {factories.map((factory) => (
                <li className="min-w-0 max-w-full" key={factory.id}>
                  <ButtonLink
                    className="ui-button whitespace-normal [overflow-wrap:anywhere]"
                    href={workspaceAgentsPath(workspaceSlug, { factory: factory.id })}
                  >
                    {factory.name}
                  </ButtonLink>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="type-secondary text-muted">
            No factories are available here. Ask a workspace owner or admin for access.
          </p>
        )}
      </section>
    </PageContainer>
  );
}
