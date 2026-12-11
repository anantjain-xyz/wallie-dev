"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod/v4";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { ResourceIdDetails } from "@/features/factory-connectors/catalog";
import { connectorCommand, readConnectorResponse } from "@/features/factory-connectors/request";
import { oauthReturnMessage, slackWorkspaceName } from "@/features/factory-connectors/slack-access";
import { ConnectionEvidence, quietConnectionAction } from "@/features/settings/connection-evidence";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  slackConnectorSetupCommandSchema,
  slackConnectorSetupResultSchema,
  slackConnectorSetupSchema,
} from "@/lib/connectors/slack/contracts";

/** The Settings → Personal section anchor; `workspacePersonalSlackPath` links to it. */
export const PERSONAL_SLACK_ANCHOR = "slack-account";

type SlackSetup = z.output<typeof slackConnectorSetupSchema>;
type SlackInstallation = SlackSetup["installations"][number];
type SlackCommand = z.input<typeof slackConnectorSetupCommandSchema>;
type RevokeCommand = Extract<SlackCommand, { action: "revoke" }>;

/** A Slack workspace and the factory endpoint through which this member can see it. */
export type PersonalSlackEntry = { endpoint: string; installation: SlackInstallation };

type LoadedSlackAccounts = {
  configured: boolean;
  entries: PersonalSlackEntry[];
  failed: boolean;
};

/**
 * Merges each factory's Slack setup into one list per Slack workspace. Identity
 * links belong to the member, not the factory, so a workspace seen through two
 * factories appears once; the copy that shows the member's own link wins.
 */
export function mergePersonalSlackSetups(
  setups: ReadonlyArray<{ endpoint: string; setup: SlackSetup }>,
): Omit<LoadedSlackAccounts, "failed"> {
  const entries = new Map<string, PersonalSlackEntry>();
  for (const { endpoint, setup } of setups) {
    for (const installation of setup.installations) {
      const known = entries.get(installation.id);
      if (!known || (!known.installation.linkedActor && installation.linkedActor)) {
        entries.set(installation.id, { endpoint, installation });
      }
    }
  }
  return {
    configured: setups.some(({ setup }) => setup.configured),
    entries: [...entries.values()].sort((a, b) =>
      slackWorkspaceName(a.installation).localeCompare(slackWorkspaceName(b.installation)),
    ),
  };
}

/** Settings → Personal → Slack account: link or unlink this member's own Slack identity. */
export function PersonalSlackAccountPanel({
  factoryIds,
  result,
  workspaceId,
}: {
  factoryIds: readonly string[];
  result: string | null;
  workspaceId: string;
}) {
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
  const loadKey = JSON.stringify([endpoints, reload]);
  const accounts = loaded?.key === loadKey ? loaded.value : null;
  const [message, setMessage] = useState<FlashMessage | null>(() => oauthReturnMessage(result));
  const [revocation, setRevocation] = useState<(RevokeCommand & { endpoint: string }) | null>(null);
  const restoreFocus = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!endpoints.length) return;
    const abort = new AbortController();
    void Promise.allSettled(
      endpoints.map((endpoint) =>
        fetch(endpoint, { signal: abort.signal })
          .then((response) => readConnectorResponse(response, slackConnectorSetupSchema))
          .then((setup) => ({ endpoint, setup })),
      ),
    ).then((results) => {
      if (abort.signal.aborted) return;
      const setups = results.flatMap((item) => (item.status === "fulfilled" ? [item.value] : []));
      setLoaded({
        key: loadKey,
        value: {
          ...mergePersonalSlackSetups(setups),
          failed: setups.length < results.length,
        },
      });
    });
    return () => abort.abort();
  }, [endpoints, loadKey]);

  const refresh = () => setReload((value) => value + 1);

  const action = useApiAction<unknown, [string, SlackCommand], true>({
    call: (endpoint, command) =>
      fetch(endpoint, connectorCommand(slackConnectorSetupCommandSchema.parse(command))),
    errorText: (_error, [, command]) =>
      command.action === "revoke"
        ? "Couldn’t unlink your Slack account. Try again."
        : "Couldn’t start Slack authorization. Try again.",
    safeError: {
      unconfirmed: "Couldn’t confirm the Slack change. Reload Slack accounts before trying again.",
    },
    onSuccess: (payload, [, command]) => {
      const response = slackConnectorSetupResultSchema.parse(payload);
      if (command.action === "revoke" && "revoked" in response) {
        refresh();
        return true;
      }
      if (command.action === "link" && "authorizationUrl" in response) {
        window.location.assign(response.authorizationUrl);
        return true;
      }
      throw new Error("Slack setup returned an unexpected result. Try again.");
    },
    setFlashMessage: setMessage,
    successText: (_payload, [, command]) =>
      command.action === "revoke" ? "Your Slack account was unlinked." : null,
  });

  async function revokeIdentity() {
    if (!revocation) return;
    const { endpoint, ...command } = revocation;
    if (await action.run(endpoint, command)) {
      // The unlink button is replaced once the list reloads, so return focus to the section.
      restoreFocus.current = document.querySelector<HTMLElement>(
        `#${PERSONAL_SLACK_ANCHOR} [data-settings-heading]`,
      );
      setRevocation(null);
    }
  }

  return (
    <div className="space-y-3">
      {!endpoints.length ? (
        <p className="text-sm text-muted">
          Slack accounts are linked through a factory. Ask a workspace owner or admin for access to
          one.
        </p>
      ) : !accounts ? (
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
              <button className="ui-button" onClick={refresh} type="button">
                Reload Slack accounts
              </button>
            </div>
          ) : null}
          {!accounts.entries.length && !accounts.failed ? (
            <p className="text-sm text-muted">
              {accounts.configured
                ? "No Slack workspace is connected to your factories yet. A factory manager connects Slack in Factory → Connectors."
                : "Slack authorization is unavailable on this deployment."}
            </p>
          ) : null}
          {accounts.entries.length ? (
            <ul className="space-y-2">
              {accounts.entries.map(({ endpoint, installation }) => {
                const link = installation.linkedActor;
                return (
                  <li
                    className="space-y-2 rounded-content border border-border p-3"
                    key={installation.id}
                  >
                    <p className="text-sm text-muted">
                      <strong className="text-base font-semibold text-foreground">
                        {slackWorkspaceName(installation)}
                      </strong>
                      {installation.teamDomain ? ` · ${installation.teamDomain}` : null}
                    </p>
                    <ResourceIdDetails ids={[installation.teamId]} label="Slack workspace ID" />
                    {link ? (
                      <>
                        <ConnectionEvidence
                          label={
                            link.displayName
                              ? `Linked as ${link.displayName}`
                              : "Slack account linked"
                          }
                          state="linked"
                        />
                        <ResourceIdDetails ids={[link.userId]} label="Slack account ID" />
                        <button
                          className={quietConnectionAction}
                          disabled={action.isBusy}
                          onClick={(event) => {
                            setMessage(null);
                            restoreFocus.current = event.currentTarget;
                            setRevocation({
                              action: "revoke",
                              endpoint,
                              installationId: installation.id,
                              linkId: link.id,
                            });
                          }}
                          type="button"
                        >
                          Unlink my Slack account
                        </button>
                      </>
                    ) : installation.status === "disconnected" ? (
                      <p className="text-sm text-muted">Slack workspace disconnected.</p>
                    ) : installation.status === "credential_unavailable" ? (
                      <p className="text-sm text-muted">Slack workspace access unavailable.</p>
                    ) : accounts.configured ? (
                      <button
                        className="ui-button"
                        disabled={action.isBusy}
                        onClick={() => {
                          setMessage(null);
                          void action.run(endpoint, {
                            action: "link",
                            installationId: installation.id,
                            expectedGeneration: installation.generation,
                          });
                        }}
                        type="button"
                      >
                        Link my Slack account
                      </button>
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
        onConfirm={() => void revokeIdentity()}
        onOpenChange={(open) => {
          if (!open) setRevocation(null);
        }}
        open={revocation !== null}
        pending={action.isBusy}
        pendingLabel="Unlinking…"
        restoreFocusRef={restoreFocus}
        title="Unlink your Slack account?"
      />
      {revocation === null ? <InlineActionMessage message={message} /> : null}
    </div>
  );
}
