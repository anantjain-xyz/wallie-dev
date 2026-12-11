import Link from "next/link";

import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { resolveGovernanceFactorySelection } from "@/features/factories/factory-selection";
import { workspaceAutomationPreviewPath } from "@/lib/routes";

export async function AutomationPreviewLink({ workspaceSlug }: { workspaceSlug: string }) {
  const factories = await loadWorkspaceFactoryOptions(workspaceSlug).catch(() => []);
  const selection = resolveGovernanceFactorySelection(
    factories.filter(({ status }) => status === "active"),
    undefined,
  );
  if (selection.kind !== "factory") return null;

  return <AutomationPreviewLinkView factory={selection.factory} workspaceSlug={workspaceSlug} />;
}

export function AutomationPreviewLinkView({
  factory,
  workspaceSlug,
}: {
  factory: { id: string; name: string };
  workspaceSlug: string;
}) {
  return (
    <p className="type-secondary break-words text-muted">
      <Link
        href={workspaceAutomationPreviewPath(workspaceSlug, { factory: factory.id })}
        className="font-medium text-accent underline"
      >
        Manage automations for {factory.name}
      </Link>
    </p>
  );
}
