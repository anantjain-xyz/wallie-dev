import { ViewTab } from "@/components/ui/view-tabs";
import type { PersonalProviderContext } from "@/features/settings/data";
import { ProviderAccessPanel } from "@/features/settings/provider-access-panel";
import { Section } from "@/features/settings/settings-ui";
import {
  AGENT_PROVIDER_DISPLAY_ORDER,
  UNSET_AGENT_PROVIDER_FALLBACK,
  normalizeAgentProviderName,
} from "@/lib/agent-config/contracts";
import { personalSettingsPath, workspaceIntegrationsPath } from "@/lib/routes";
import { AGENT_PROVIDER_LABELS, type AgentProvider } from "@/lib/sandbox/types";

export async function PersonalProviderAccess({
  canManageWorkspace,
  codexStatus,
  context,
  requestedProvider,
  workspaceId,
  workspaceSlug,
}: {
  canManageWorkspace: boolean;
  codexStatus?: string;
  context: Promise<PersonalProviderContext>;
  requestedProvider?: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const providerContext = await context.catch(() => null);
  const provider = codexStatus
    ? "codex"
    : (normalizeAgentProviderName(requestedProvider) ??
      providerContext?.provider ??
      UNSET_AGENT_PROVIDER_FALLBACK);
  const providerHref = (selected: AgentProvider) =>
    personalSettingsPath(workspaceSlug, "provider-access", { provider: selected });
  return (
    <Section
      anchorId="provider-access"
      tagline="Your own agent credentials, shared across your workspaces. Sessions you start in a member-run factory use them."
      title="Provider access"
    >
      {providerContext ? (
        // The personal half of the workspace setup check: whether *your* credential is ready
        // for the provider the default factory runs. Workspace → Integrations checks the rest.
        <p className="mb-3 type-secondary text-muted">
          This workspace’s default factory runs {AGENT_PROVIDER_LABELS[providerContext.provider]}.
          Check your access to it here before you start a member-run session.
        </p>
      ) : null}
      <nav aria-label="Agent providers" className="mb-4 flex flex-wrap gap-1">
        {AGENT_PROVIDER_DISPLAY_ORDER.map((name) => (
          <ViewTab current={provider === name} href={providerHref(name)} key={name}>
            {AGENT_PROVIDER_LABELS[name]}
          </ViewTab>
        ))}
      </nav>
      <ProviderAccessPanel
        connectFlash={codexStatus}
        key={provider}
        provider={provider}
        returnTo={providerHref(provider)}
        sandboxConnectionHref={
          canManageWorkspace ? workspaceIntegrationsPath(workspaceSlug, "sandbox") : undefined
        }
        sandboxConnectionReady={providerContext?.sandboxReady}
        sandboxConnectionUnavailable={providerContext === null}
        selectedModel={providerContext?.provider === provider ? providerContext.model : undefined}
        workspaceId={workspaceId}
      />
    </Section>
  );
}
