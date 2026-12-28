"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod/v4";

import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { ResourceIdDetails } from "@/features/factory-connectors/catalog";
import { connectorCommand, readConnectorResponse } from "@/features/factory-connectors/request";
import { oauthReturnMessage, slackWorkspaceName } from "@/features/factory-connectors/slack-access";
import { ConnectionEvidence, quietConnectionAction } from "@/features/settings/connection-evidence";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  ownSlackLinksSchema,
  slackConnectorSetupCommandSchema,
  slackConnectorSetupResultSchema,
  slackConnectorSetupSchema,
  unlinkOwnSlackResultSchema,
  unlinkOwnSlackSchema,
} from "@/lib/connectors/slack/contracts";
import { PERSONAL_SLACK_ANCHOR } from "@/lib/routes";

type SlackSetup = z.output<typeof slackConnectorSetupSchema>;
type SlackInstallation = SlackSetup["installations"][number];
type OwnSlackLink = z.output<typeof ownSlackLinksSchema>["links"][number];
type LinkCommand = Extract<z.input<typeof slackConnectorSetupCommandSchema>, { action: "link" }>;
type PersonalSlackCommand =
  | (LinkCommand & { endpoint: string })
  | { action: "unlink"; linkId: string };

/** A Slack workspace this member linked, can link through a factory endpoint, or both. */
type PersonalSlackEntry = Pick<SlackInstallation, "id" | "teamId" | "teamName"> & {
  link: { id: string; userId: string } | null;
  offer: (Pick<SlackInstallation, "generation" | "status"> & { endpoint: string }) | null;
};

type LoadedSlackAccounts = {
  configured: boolean;
  entries: PersonalSlackEntry[];
  failed: boolean;
};

/**
 * One list per Slack workspace from the member's own links and each factory's
 * Slack setup. A link belongs to the member, so it is listed even when no
 * factory shows its workspace; a factory is only needed to offer a new link.
 */
function mergePersonalSlackAccounts(
  links: readonly OwnSlackLink[],
  setups: ReadonlyArray<{ endpoint: string; setup: SlackSetup }>,
): Omit<LoadedSlackAccounts, "failed"> {
  const entries = new Map<string, PersonalSlackEntry>();
  for (const { id, userId, installationId, teamId, teamName } of links) {
    const link = { id, userId };
    entries.set(installationId, { id: installationId, teamId, teamName, link, offer: null });
  }
  for (const { endpoint, setup } of setups) {
    for (const { id, teamId, teamName, generation, status, linkedActor } of setup.installations) {
      const known = entries.get(id);
      entries.set(id, {
        id,
        teamId,
        teamName,
        link: known?.link ?? linkedActor,
        offer: known?.offer ?? { endpoint, generation, status },
      });
    }
  }
  return {
    configured: setups.some(({ setup }) => setup.configured),
    entries: [...entries.values()].sort((a, b) =>
      slackWorkspaceName(a).localeCompare(slackWorkspaceName(b)),
    ),
  };
}

/** Settings → Slack account: link or unlink this member's own Slack identity. */
export function PersonalSlackAccountPanel({
  factoryIds,
  result,
  workspaceId,
}: {
  factoryIds: readonly string[];
  result: string | null;
  workspaceId: string;
}) {
  const linksEndpoint = `/api/workspaces/${workspaceId}/slack-links`;
  const factoryKey = factoryIds.join(",");
  const endpoints = useMemo(
    () =>
      factoryKey
        ? factoryKey
            .split(",")
            .map((id) => `/api/workspaces/${workspaceId}/factories/${id}/connectors/slack`)
        : [],
    [factoryKey, workspaceId],
  );
  const [loaded, setLoaded] = useState<{ key: string; value: LoadedSlackAccounts } | null>(null);
  const [reload, setReload] = useState(0);
  const loadKey = JSON.stringify([linksEndpoint, endpoints, reload]);
  const accounts = loaded?.key === loadKey ? loaded.value : null;
  const [message, setMessage] = useState<FlashMessage | null>(() => oauthReturnMessage(result));
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);
  const restoreFocus = useRef<HTMLElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    const read = (endpoint: string) => fetch(endpoint, { signal: abort.signal });
    void Promise.all([
      read(linksEndpoint)
        .then((response) => readConnectorResponse(response, ownSlackLinksSchema))
        .catch(() => null),
      Promise.allSettled(
        endpoints.map((endpoint) =>
          read(endpoint)
            .then((response) => readConnectorResponse(response, slackConnectorSetupSchema))
            .then((setup) => ({ endpoint, setup })),
        ),
      ),
    ]).then(([own, results]) => {
      if (abort.signal.aborted) return;
      const setups = results.flatMap((item) => (item.status === "fulfilled" ? [item.value] : []));
      setLoaded({
        key: loadKey,
        value: {
          ...mergePersonalSlackAccounts(own?.links ?? [], setups),
          failed: own === null || setups.length < results.length,
        },
      });
    });
    return () => abort.abort();
  }, [endpoints, linksEndpoint, loadKey]);

  const refresh = () => setReload((value) => value + 1);

  const action = useApiAction<unknown, [PersonalSlackCommand], true>({
    call: (command) => {
      if (command.action === "unlink") {
        const { linkId } = command;
        return fetch(
          linksEndpoint,
          connectorCommand(unlinkOwnSlackSchema.parse({ linkId }), "DELETE"),
        );
      }
      const { endpoint, ...link } = command;
      return fetch(endpoint, connectorCommand(slackConnectorSetupCommandSchema.parse(link)));
    },
    errorText: (_error, [command]) =>
      command.action === "unlink"
        ? "Couldn’t unlink your Slack account. Try again."
        : "Couldn’t start Slack authorization. Try again.",
    safeError: {
      unconfirmed: "Couldn’t confirm the Slack change. Reload Slack accounts before trying again.",
    },
    onSuccess: (payload, [command]) => {
      if (command.action === "unlink") {
        unlinkOwnSlackResultSchema.parse(payload);
        refresh();
        return true;
      }
      const response = slackConnectorSetupResultSchema.parse(payload);
      if ("authorizationUrl" in response) {
        window.location.assign(response.authorizationUrl);
        return true;
      }
      throw new Error("Slack setup returned an unexpected result. Try again.");
    },
    setFlashMessage: setMessage,
    successText: (_payload, [command]) =>
      command.action === "unlink" ? "Your Slack account was unlinked." : null,
  });

  async function unlinkAccount() {
    if (!unlinkingId) return;
    if (await action.run({ action: "unlink", linkId: unlinkingId })) {
      // The unlink button is replaced once the list reloads, so return focus to the section.
      restoreFocus.current = document.querySelector<HTMLElement>(
        `#${PERSONAL_SLACK_ANCHOR} [data-settings-heading]`,
      );
      setUnlinkingId(null);
    }
  }

  return (
    <div className="space-y-3">
      {!accounts ? (
        <p className="text-sm text-muted" role="status">
          Loading Slack accounts…
        </p>
      ) : (
        <>
          {accounts.failed ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-danger" role="alert">
                {accounts.entries.length
                  ? "Some Slack workspaces couldn’t be loaded."
                  : "Slack accounts are unavailable."}
              </p>
              <Button className="ui-button" onClick={refresh} type="button">
                Reload Slack accounts
              </Button>
            </div>
          ) : null}
          {!accounts.entries.length && !accounts.failed ? (
            <p className="text-sm text-muted">
              {!endpoints.length
                ? "Slack accounts are linked through a factory. Ask a workspace owner or admin for access to one."
                : accounts.configured
                  ? "No Slack workspace is connected to your factories yet. A factory manager connects Slack in Factory → Connectors."
                  : "Slack authorization is unavailable on this deployment."}
            </p>
          ) : null}
          {accounts.entries.length ? (
            <ul className="space-y-2">
              {accounts.entries.map((entry) => {
                const { link, offer } = entry;
                return (
                  <li className="ui-sheet space-y-2 p-3 sm:p-4" key={entry.id}>
                    <p className="text-sm text-muted">
                      <strong className="text-base font-semibold text-foreground">
                        {slackWorkspaceName(entry)}
                      </strong>
                    </p>
                    <ResourceIdDetails ids={[entry.teamId]} label="Slack workspace ID" />
                    {link ? (
                      <>
                        <ConnectionEvidence label="Slack account linked" state="linked" />
                        <ResourceIdDetails ids={[link.userId]} label="Slack account ID" />
                        <button
                          className={quietConnectionAction}
                          disabled={action.isBusy}
                          onClick={(event) => {
                            setMessage(null);
                            restoreFocus.current = event.currentTarget;
                            setUnlinkingId(link.id);
                          }}
                          type="button"
                        >
                          Unlink my Slack account
                        </button>
                      </>
                    ) : offer?.status === "disconnected" ? (
                      <p className="text-sm text-muted">Slack workspace disconnected.</p>
                    ) : offer?.status === "credential_unavailable" ? (
                      <p className="text-sm text-muted">Slack workspace access unavailable.</p>
                    ) : offer && accounts.configured ? (
                      <Button
                        className="ui-button"
                        disabled={action.isBusy}
                        onClick={() => {
                          setMessage(null);
                          void action.run({
                            action: "link",
                            endpoint: offer.endpoint,
                            installationId: entry.id,
                            expectedGeneration: offer.generation,
                          });
                        }}
                        type="button"
                      >
                        Link my Slack account
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      )}
      <DestructiveConfirmationDialog
        actionLabel="Unlink account"
        description="Wallie will stop recognizing actions from your Slack account as yours. This won’t disconnect the Slack workspace. You can link your account again later."
        errorMessage={message?.kind === "error" ? message.text : null}
        onConfirm={() => void unlinkAccount()}
        onOpenChange={(open) => {
          if (!open) setUnlinkingId(null);
        }}
        open={unlinkingId !== null}
        pending={action.isBusy}
        pendingLabel="Unlinking…"
        restoreFocusRef={restoreFocus}
        title="Unlink your Slack account?"
      />
      {unlinkingId === null ? <InlineActionMessage message={message} /> : null}
    </div>
  );
}
