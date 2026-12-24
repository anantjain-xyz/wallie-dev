import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { BackLink } from "@/components/ui/back-link";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState, ListSheet } from "@/components/ui/page-sections";
import { PAGE_HEADER_TITLE_CLASS, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { FactoryAuthoringFocus } from "@/features/factories/factory-authoring-focus";
import {
  AgentDirectoryDraftScope,
  AgentDirectoryFactorySelector,
} from "@/features/factory-agents/agent-directory-draft";
import { AgentDirectoryRow } from "@/features/factory-agents/agent-directory-row";
import { AgentFactoryRecovery } from "@/features/factory-agents/agent-factory-recovery";
import { agentListQuery } from "@/features/factory-agents/agent-navigation";
import { loadAgentPageScope, loadAgentsList } from "@/features/factory-agents/agent-pages-data";
import { AgentPromptForm } from "@/features/factory-agents/agent-prompt-form";
import { workspaceAgentDetailPath, workspaceAgentsPath } from "@/lib/routes";

export default scopeFactoryIndex(AgentsPage, {
  picker: "guarded",
  resetParams: ["q", "new"],
  route: "agents",
  title: "Agents",
});

async function AgentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<{
    factory?: string | string[];
    after?: string | string[];
    q?: string | string[];
    new?: string | string[];
  }>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const { scope, factories, selection } = await loadAgentPageScope(workspaceSlug, query.factory);
  if (!scope)
    return (
      <AgentFactoryRecovery
        choose={selection === "choose"}
        factories={factories}
        workspaceSlug={workspaceSlug}
      />
    );

  const { factory, canEditPrompt, workspaceId } = scope;
  const { q, after } = agentListQuery(query);
  const factoryQuery = { factory: factory.id };
  const directoryQuery = { ...factoryQuery, q };
  const selector = (
    <AgentDirectoryFactorySelector factories={factories} selectedValue={factory.id} />
  );

  if (canEditPrompt && query.new === "1") {
    return (
      <AgentDirectoryDraftScope>
        <PageContainer className="max-w-[800px] pt-5 sm:pt-10">
          <PageHeader
            actions={selector}
            actionsRightOnDesktop
            eyebrow={
              <BackLink
                className="underline underline-offset-4"
                href={`${workspaceAgentsPath(workspaceSlug, { ...directoryQuery, after })}#new-agent`}
              >
                Back to agents
              </BackLink>
            }
            eyebrowAsPlain
            title={
              <h1
                className={`${PAGE_HEADER_TITLE_CLASS} scroll-mt-24`}
                id="new-agent"
                tabIndex={-1}
              >
                New agent
              </h1>
            }
            titleAsChild
          />
          <FactoryAuthoringFocus target="new-agent" />
          <AgentPromptForm
            factoryId={factory.id}
            form={{ kind: "create" }}
            key={factory.id}
            listQuery={{ q, after }}
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
          />
        </PageContainer>
      </AgentDirectoryDraftScope>
    );
  }

  const { agents, nextAfterId, releaseNumber, usesFactoryDefault } = await loadAgentsList(scope, {
    afterId: after,
    search: q,
  });
  const empty = !agents.length && !q && !after;
  const newAgentHref = `${workspaceAgentsPath(workspaceSlug, { ...directoryQuery, after, new: "1" })}#new-agent`;
  const showSearch = Boolean(q || after || nextAfterId || agents.length > 6);
  const detailHref = (agentId: string, hash = "") =>
    `${workspaceAgentDetailPath(workspaceSlug, agentId, { ...directoryQuery, after })}${hash}`;

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        title="Agents"
        description="Reusable system prompts. A saved revision runs only after a release or a workflow step pins it."
        actions={
          <>
            {selector}
            {canEditPrompt && !empty ? (
              <ButtonLink className="ui-button" href={newAgentHref} id="new-agent">
                New agent
              </ButtonLink>
            ) : null}
          </>
        }
        actionsRightOnDesktop
      />
      {canEditPrompt ? <FactoryAuthoringFocus target="new-agent" /> : null}
      {empty ? (
        <section aria-label="Factory agents">
          <EmptyState
            action={
              canEditPrompt ? (
                <ButtonLink
                  className="ui-button ui-button-primary"
                  href={newAgentHref}
                  id="new-agent"
                >
                  New agent
                </ButtonLink>
              ) : null
            }
            description="An agent is a reusable system prompt. Save a prompt, then pin it in a release or a workflow step."
            illustration="blueprint"
            title="No agents in this factory yet"
          />
        </section>
      ) : (
        <ListSheet
          footer={
            after || nextAfterId ? (
              <div className="flex flex-wrap gap-2">
                {after && (
                  <ButtonLink
                    className="ui-button"
                    href={workspaceAgentsPath(workspaceSlug, directoryQuery)}
                  >
                    First page
                  </ButtonLink>
                )}
                {nextAfterId && (
                  <ButtonLink
                    className="ui-button"
                    href={workspaceAgentsPath(workspaceSlug, {
                      ...directoryQuery,
                      after: nextAfterId,
                    })}
                  >
                    More agents
                  </ButtonLink>
                )}
              </div>
            ) : undefined
          }
          header={
            showSearch ? (
              <form
                action={workspaceAgentsPath(workspaceSlug)}
                className="flex flex-wrap items-end gap-2"
                key={`${factory.id}:${q ?? ""}`}
                method="get"
                role="search"
              >
                <input name="factory" type="hidden" value={factory.id} />
                <label className="min-w-0 max-w-lg flex-1 basis-52 space-y-1.5">
                  <span className="block type-label text-foreground">
                    Search agents by name or identifier
                  </span>
                  <input
                    autoComplete="off"
                    className="ui-input"
                    defaultValue={q}
                    maxLength={120}
                    name="q"
                    type="search"
                  />
                </label>
                <Button className="ui-button" type="submit">
                  Search
                </Button>
                {q && (
                  <ButtonLink
                    className="ui-button"
                    href={workspaceAgentsPath(workspaceSlug, factoryQuery)}
                  >
                    Clear search
                  </ButtonLink>
                )}
              </form>
            ) : undefined
          }
          label="Factory agents"
        >
          {agents.length ? (
            agents.map((agent) => (
              <AgentDirectoryRow
                agent={agent}
                canEditPrompt={canEditPrompt}
                href={detailHref(agent.id)}
                key={agent.id}
                releaseNumber={releaseNumber}
                usesFactoryDefault={usesFactoryDefault}
                writeHref={detailHref(agent.id, "#new-prompt-revision")}
              />
            ))
          ) : (
            <li>
              <EmptyState
                density="compact"
                description={
                  after
                    ? "You’ve reached the end of the agent list."
                    : "Try a broader search or clear the filters to see every agent."
                }
                illustration={after ? "page-end" : "search-empty"}
                surface="embedded"
                title={after ? "No agents on this page." : "No matching agents."}
              />
            </li>
          )}
        </ListSheet>
      )}
    </PageContainer>
  );
}
