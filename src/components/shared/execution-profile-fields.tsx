import { MetadataItem } from "@/components/ui/page-shell";
import type { RecordedRunExecutionProfile } from "@/lib/factory-definitions/execution-profile-contracts";
import { AGENT_PROVIDER_LABELS, SANDBOX_PROVIDER_LABELS } from "@/lib/sandbox/types";

export function ExecutionProfileFields({
  profile,
}: {
  profile: Pick<RecordedRunExecutionProfile, "provider" | "model" | "effort" | "sandboxProvider"> &
    Partial<Pick<RecordedRunExecutionProfile, "maxTurns">>;
}) {
  return (
    <>
      <MetadataItem label="Harness" value={AGENT_PROVIDER_LABELS[profile.provider]} />
      <MetadataItem
        label="Model"
        monospace
        value={<span className="[overflow-wrap:anywhere]">{profile.model}</span>}
      />
      {profile.effort && <MetadataItem label="Effort" value={profile.effort} />}
      {profile.maxTurns != null && <MetadataItem label="Maximum turns" value={profile.maxTurns} />}
      <MetadataItem
        label="Sandbox"
        value={
          profile.sandboxProvider ? SANDBOX_PROVIDER_LABELS[profile.sandboxProvider] : "Unrecorded"
        }
      />
    </>
  );
}
