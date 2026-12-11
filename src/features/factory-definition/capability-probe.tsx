import { useCallback, useEffect, useId, useState, type ComponentProps } from "react";

import { SelectField } from "@/components/ui/select";
import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";
import type { FactoryEditorDocument } from "@/lib/factory-definitions/editor-contracts";
import { factoryWritableRepositoryIds } from "@/lib/factory-definitions/repository-bindings";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";

import { capabilityRuntimeRows } from "./stage-runtime";

type FactoryCapabilityProbeProps = Pick<
  ComponentProps<typeof SandboxCapabilitySection>,
  | "canManage"
  | "onCheckChange"
  | "onCurrentChange"
  | "repositories"
  | "sandboxConnected"
  | "setFlashMessage"
  | "workspaceId"
> & {
  connectionRevision?: string | null;
  definitionEndpoint: string;
  pinnedRepositoryId?: string;
  target: FactoryEditorDocument;
};

/**
 * The sandbox check for a saved definition. A definition whose stages use
 * more than one runtime gets one check per runtime; activation needs all of
 * them current. `onCurrentChange` reports whether every check is current, and
 * `null` while any of them is still loading.
 */
export function FactoryCapabilityProbe({
  connectionRevision,
  definitionEndpoint,
  onCurrentChange,
  pinnedRepositoryId,
  repositories,
  target,
  ...props
}: FactoryCapabilityProbeProps) {
  const headingId = useId();
  const [repositoryId, setRepositoryId] = useState(target.bundle.repositoryId);
  const [current, setCurrent] = useState<Record<string, boolean | null>>({});
  const writableIds = factoryWritableRepositoryIds(target.bundle);
  const writableRepositories = repositories.filter(({ id }) => writableIds.includes(id));
  const provider = target.bundle.sandboxProvider;
  const matchesCurrentSetup = useCallback(
    (check: SandboxCapabilityCheckState) =>
      Boolean(connectionRevision) &&
      check.sandboxProvider === provider &&
      check.sandboxConnectionRevision === connectionRevision,
    [connectionRevision, provider],
  );
  const definitionTarget = {
    endpoint: definitionEndpoint,
    id: target.id,
    kind: target.kind,
    repositoryId: pinnedRepositoryId ?? repositoryId,
    onRepositoryChange: !pinnedRepositoryId && writableIds.length > 1 ? setRepositoryId : undefined,
  };
  const runtimes = capabilityRuntimeRows(target.bundle);
  const currentChange = useCallback(
    (key: string) => (value: boolean | null) =>
      setCurrent((previous) =>
        previous[key] === value ? previous : { ...previous, [key]: value },
      ),
    [],
  );

  const several = runtimes.length !== 1;
  const allCurrent = runtimes.some(({ key }) => current[key] == null)
    ? null
    : runtimes.every(({ key }) => current[key]);
  useEffect(() => {
    if (several) onCurrentChange?.(allCurrent);
  }, [allCurrent, onCurrentChange, several]);

  if (!several) {
    return (
      <SandboxCapabilitySection
        {...props}
        definitionTarget={definitionTarget}
        initialCheck={null}
        matchesCurrentSetup={matchesCurrentSetup}
        onCurrentChange={onCurrentChange}
        repositories={writableRepositories}
      />
    );
  }

  const repository = writableRepositories.find(({ id }) => id === definitionTarget.repositoryId);
  const checked = runtimes.filter(({ key }) => current[key]).length;
  return (
    <div className="space-y-4">
      {definitionTarget.onRepositoryChange ? (
        <SelectField
          className="min-w-64"
          disabled={!props.canManage || !writableRepositories.length}
          fallbackLabel="Repository unavailable"
          label="Repository"
          onValueChange={definitionTarget.onRepositoryChange}
          options={writableRepositories
            .filter(({ isArchived }) => !isArchived)
            .map(({ fullName, id }) => ({ label: fullName, value: id }))}
          value={definitionTarget.repositoryId}
        />
      ) : (
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted">Repository</p>
          <p className="break-words text-sm text-foreground">
            {repository?.fullName ?? "Unavailable"}
          </p>
        </div>
      )}
      <p
        className={`type-secondary ${checked === runtimes.length ? "text-success" : "text-warning"}`}
        role="status"
      >
        {checked} of {runtimes.length} runtimes checked.
        {checked === runtimes.length
          ? ""
          : " Publishing needs a passing check for each runtime this definition uses."}
      </p>
      <ul aria-label="Runtimes to check" className="space-y-3">
        {runtimes.map((runtime, index) => (
          <li
            aria-labelledby={`${headingId}-${index}`}
            className="min-w-0 rounded-content border border-border p-3 sm:p-4"
            key={runtime.key}
          >
            <div className="mb-3 min-w-0">
              <h4
                className="text-[13px] font-semibold text-foreground [overflow-wrap:anywhere]"
                id={`${headingId}-${index}`}
              >
                {runtime.label}
              </h4>
              <p className="text-xs text-muted [overflow-wrap:anywhere]">{runtime.usage}</p>
            </div>
            <SandboxCapabilitySection
              {...props}
              definitionTarget={{
                ...definitionTarget,
                repositoryHidden: true,
                runtime: {
                  provider: runtime.provider,
                  model: runtime.model,
                  labelId: `${headingId}-${index}`,
                },
              }}
              initialCheck={null}
              matchesCurrentSetup={matchesCurrentSetup}
              onCurrentChange={currentChange(runtime.key)}
              repositories={writableRepositories}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
