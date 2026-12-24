import { Button } from "@/components/ui/button";
import { quietConnectionAction } from "@/features/settings/connection-evidence";

/**
 * Unlinks GitHub from one workspace. A server component with a native
 * disclosure, so the confirmation adds nothing to the settings client bundle.
 * The route deletes only this workspace's installation row; its repository
 * profiles and onboarding status cascade with it.
 */
export function GitHubDisconnectForm({ workspaceId }: { workspaceId: string }) {
  return (
    <details>
      <summary className={`${quietConnectionAction} w-fit cursor-pointer`}>Disconnect</summary>
      <form action="/api/github/disconnect" className="mt-2 space-y-2" method="post">
        <p className="text-[13px] leading-6 text-muted">
          Disconnect GitHub from this workspace? Its repository settings are removed. Other
          workspaces linked to this installation keep their access.
        </p>
        <input name="workspaceId" type="hidden" value={workspaceId} />
        <Button className="ui-button" type="submit">
          Confirm disconnect
        </Button>
      </form>
    </details>
  );
}
