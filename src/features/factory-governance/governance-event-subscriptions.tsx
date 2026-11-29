"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { PageSection } from "@/components/ui/page-shell";
import { requestAccess } from "./access-request";
import { CopyGovernanceId, GovernanceSelect } from "./governance-fields";
import { GovernanceTime } from "@/features/factory-governance/governance-resource-link";
import { type FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import type { loadFactoryEventDeliveries } from "@/lib/factory-event-subscriptions/management";
import type { loadGovernanceSubscriptions } from "./governance-subscriptions-data";
import {
  createFactoryEventSubscriptionSchema,
  factoryOutboundEventLabels,
  type FactoryEventSubscriptionCommand,
} from "@/lib/factory-event-subscriptions/management-contracts";

type SubscriptionData = Awaited<ReturnType<typeof loadGovernanceSubscriptions>>;
type Subscription = Pick<
  SubscriptionData["subscriptions"][number],
  | "authorized"
  | "credential_id"
  | "credential_kind"
  | "credentialLabel"
  | "endpoint_url"
  | "event_types"
  | "id"
  | "name"
  | "status"
>;
type SubscriptionSettings = {
  authorizations: SubscriptionData["authorizations"];
  subscriptions: Subscription[];
};
type DeliveryPage = Awaited<ReturnType<typeof loadFactoryEventDeliveries>>;

const deliveryLabels = {
  queued: "Queued",
  claimed: "Preparing",
  sending: "Sending",
  delivered: "Delivered",
  failed: "Failed",
  unknown: "Delivery unconfirmed",
  revoked: "Authority revoked",
};

function credentialKindLabel(kind: Subscription["credential_kind"]) {
  return kind === "machine_token" ? "Machine token" : "OAuth connection";
}

const unconfirmedWarning = "The receiver may already have processed this event.";
const deliveryLoadError = "Couldn’t load deliveries. Try loading them again.";

export function GovernanceEventSubscriptions({
  data,
  endpoint,
}: {
  data: SubscriptionSettings | null;
  endpoint: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <PageSection
      anchorId="event-subscriptions"
      className="scroll-mt-24"
      title="Event subscriptions"
    >
      {!data ? (
        <p className="type-secondary text-muted">
          Couldn’t load event subscriptions. Reload this page to try again.
        </p>
      ) : (
        <div className="space-y-4">
          {data.subscriptions.length ? (
            <ul className="ui-sheet divide-y divide-border">
              {data.subscriptions.map((subscription) => (
                <SubscriptionRow
                  endpoint={endpoint}
                  expanded={selected === subscription.id}
                  onToggle={() =>
                    setSelected((id) => (id === subscription.id ? null : subscription.id))
                  }
                  key={subscription.id}
                  subscription={subscription}
                />
              ))}
            </ul>
          ) : (
            <p className="type-secondary text-muted">No event subscriptions yet.</p>
          )}
          <EventSubscriptionForm
            key={endpoint}
            authorizations={data.authorizations}
            endpoint={endpoint}
            initiallyOpen={!data.subscriptions.length}
          />
        </div>
      )}
    </PageSection>
  );
}

function EventSubscriptionForm({
  authorizations,
  endpoint,
  initiallyOpen,
}: {
  authorizations: SubscriptionSettings["authorizations"];
  endpoint: string;
  initiallyOpen: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [authority, setAuthority] = useState("");
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [signingSecret, setSigningSecret] = useState<string | null>(null);
  const unavailable =
    "Couldn’t confirm subscription creation. Reload Access and check the subscriptions before trying again.";
  const action = useApiAction<{ signingSecret?: unknown }, [FactoryEventSubscriptionCommand]>({
    call: (command) => requestAccess(endpoint, unavailable, command),
    errorText: unavailable,
    successText: "Subscription created. Verify the endpoint to start delivery.",
    onSuccess: ({ signingSecret }) => {
      if (typeof signingSecret !== "string" || !signingSecret) throw new Error(unavailable);
      setSigningSecret(signingSecret);
      setAuthority("");
      form.current?.reset();
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  useEffect(() => {
    if (signingSecret) copyButton.current?.focus();
  }, [signingSecret]);

  async function copySecret() {
    if (!signingSecret) return;
    try {
      await navigator.clipboard.writeText(signingSecret);
      setFeedback({ kind: "success", text: "Signing secret copied." });
    } catch {
      setFeedback({ kind: "error", text: "Select and copy the signing secret manually." });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const authorization = authorizations.find(
      (choice) => `${choice.credential_kind}:${choice.credential_id}` === fields.get("authority"),
    );
    const command = createFactoryEventSubscriptionSchema.safeParse({
      action: "create",
      name: fields.get("name"),
      destination: fields.get("destination"),
      credentialKind: authorization?.credential_kind,
      credentialId: authorization?.credential_id,
      eventTypes: fields.getAll("eventType"),
    });
    if (!command.success) {
      setFeedback({
        kind: "error",
        text: "Enter a name and public HTTPS endpoint. Choose a delivery credential and at least one event.",
      });
      return;
    }
    setFeedback(null);
    void action.run(command.data);
  }

  return (
    <div className="space-y-3">
      {signingSecret ? (
        <div aria-label="Signing secret" className="ui-sheet space-y-3 p-4 sm:p-5" role="region">
          <p className="type-label text-foreground">Signing secret</p>
          <p className="type-secondary text-muted">
            Save this secret in your receiver. Wallie shows it once.
          </p>
          <code className="block text-sm text-foreground select-all [overflow-wrap:anywhere]">
            {signingSecret}
          </code>
          <div className="flex flex-wrap gap-2">
            <button
              className="ui-button ui-button-primary"
              onClick={() => void copySecret()}
              ref={copyButton}
              type="button"
            >
              Copy secret
            </button>
            <button
              className="ui-button"
              onClick={() => {
                setSigningSecret(null);
                setFeedback(null);
                requestAnimationFrame(() => {
                  if (disclosure.current) disclosure.current.open = true;
                  name.current?.focus();
                });
              }}
              type="button"
            >
              Dismiss secret
            </button>
          </div>
        </div>
      ) : null}
      <InlineActionMessage message={feedback} />
      {authorizations.length ? (
        <details open={initiallyOpen || undefined} ref={disclosure}>
          <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2.5 focus-visible:outline-2 focus-visible:outline-accent">
            Add an event subscription
          </summary>
          <form className="ui-sheet mt-2 min-w-0 space-y-4 p-4 sm:p-5" onSubmit={submit} ref={form}>
            <fieldset className="space-y-4" disabled={action.isBusy || Boolean(signingSecret)}>
              <legend className="sr-only">Add an event subscription</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block min-w-0 space-y-1.5">
                  <span className="type-label text-foreground">Name</span>
                  <input className="ui-input" maxLength={120} name="name" ref={name} required />
                </label>
                <label className="block min-w-0 space-y-1.5">
                  <span className="type-label text-foreground">Public HTTPS endpoint</span>
                  <input
                    className="ui-input"
                    maxLength={2048}
                    name="destination"
                    required
                    type="url"
                  />
                </label>
              </div>
              <GovernanceSelect
                choices={authorizations.map((authorization) => ({
                  id: `${authorization.credential_kind}:${authorization.credential_id}`,
                  label: `${authorization.credential_name} · ${credentialKindLabel(authorization.credential_kind)} · ${authorization.scopeLabel}`,
                }))}
                emptyOption={{ disabled: true, label: "Choose a credential", value: "" }}
                label="Delivery credential"
                labelClassName="type-label text-foreground"
                name="authority"
                onValueChange={setAuthority}
                required
                search
                value={authority}
                wrap
              />
              <fieldset className="grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                <legend className="type-label mb-2 text-foreground">Events</legend>
                {Object.entries(factoryOutboundEventLabels).map(([value, label]) => (
                  <label className="flex items-start gap-2 text-sm text-foreground" key={value}>
                    <input className="mt-0.5" name="eventType" type="checkbox" value={value} />
                    {label}
                  </label>
                ))}
              </fieldset>
              <button className="ui-button ui-button-primary" type="submit">
                <ActionButtonLabel
                  idle="Create subscription"
                  pending={action.isBusy}
                  pendingLabel="Creating…"
                />
              </button>
            </fieldset>
          </form>
        </details>
      ) : (
        <p className="type-secondary text-muted">
          To create a subscription, use a machine token or OAuth connection with the Read sessions
          permission.
        </p>
      )}
    </div>
  );
}

function SubscriptionRow({
  endpoint,
  expanded,
  onToggle,
  subscription,
}: {
  endpoint: string;
  expanded: boolean;
  onToggle: () => void;
  subscription: Subscription;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [confirm, setConfirm] = useState(false);
  const unavailable =
    "Couldn’t confirm the subscription update. Refresh this page before trying again.";
  const action = useApiAction<
    { verified?: unknown; revoked?: unknown },
    [FactoryEventSubscriptionCommand]
  >({
    call: (command) =>
      requestAccess(
        endpoint,
        command.action === "verify"
          ? "Couldn’t confirm subscription activation. Refresh before trying again."
          : unavailable,
        command,
      ),
    errorText: unavailable,
    successText: (_payload, [command]) =>
      command.action === "verify" ? "Endpoint verified." : "Subscription revoked.",
    onSuccess: (receipt, [command]) => {
      if ((command.action === "verify" ? receipt.verified : receipt.revoked) !== true)
        throw new Error(unavailable);
      setConfirm(false);
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });
  const { authorized, endpoint_url, event_types, id, name, status } = subscription;
  const statusLabel =
    status === "revoked"
      ? "Revoked"
      : !authorized
        ? "Authorization unavailable"
        : status === "pending"
          ? "Awaiting verification"
          : "Active";

  return (
    <li className="space-y-3 p-4 sm:p-5">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{name}</h3>
        <p className="type-secondary text-muted [overflow-wrap:anywhere]">{endpoint_url}</p>
        <p className="type-secondary text-muted">
          {statusLabel} · {event_types.map((event) => factoryOutboundEventLabels[event]).join(", ")}
        </p>
      </div>
      <InlineActionMessage message={confirm ? null : feedback} />
      {status === "pending" && authorized ? (
        <p className="type-secondary text-muted">
          Configure the endpoint to echo the verification challenge in its{" "}
          <code translate="no">Wallie-Verification</code> response header.
        </p>
      ) : null}
      {!authorized && status !== "revoked" && (
        <div className="space-y-1 type-secondary text-muted">
          <p className="[overflow-wrap:anywhere]">
            Delivery credential: {subscription.credentialLabel ?? "Name unavailable"} ·{" "}
            {credentialKindLabel(subscription.credential_kind)}
          </p>
          <p>
            This subscription can’t be reauthorized. Create a replacement with an eligible
            credential, then verify its endpoint.
          </p>
          {!subscription.credentialLabel && (
            <details>
              <summary className="cursor-pointer">Technical details</summary>
              <CopyGovernanceId label="Credential ID" value={subscription.credential_id} />
            </details>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="ui-button" aria-expanded={expanded} onClick={onToggle} type="button">
          {expanded ? "Hide deliveries" : "View deliveries"}
          <span className="sr-only"> for {name}</span>
        </button>
        {status === "pending" && authorized ? (
          <button
            className="ui-button"
            disabled={action.isBusy}
            onClick={() => void action.run({ action: "verify", subscriptionId: id })}
            type="button"
          >
            <ActionButtonLabel
              idle="Verify endpoint"
              pending={action.isBusy && !confirm}
              pendingLabel="Verifying…"
            />
          </button>
        ) : null}
        {status !== "revoked" ? (
          <DestructiveConfirmationDialog
            actionLabel="Revoke subscription"
            cancelLabel="Keep subscription"
            description="Wallie will stop sending events to this subscription. This doesn’t revoke the delivery credential."
            errorMessage={confirm && feedback?.kind === "error" ? feedback.text : null}
            onConfirm={() => void action.run({ action: "revoke", subscriptionId: id })}
            onOpenChange={(open) => {
              setFeedback(null);
              setConfirm(open);
            }}
            open={confirm}
            pending={confirm && action.isBusy}
            pendingLabel="Revoking…"
            title={<span className="[overflow-wrap:anywhere]">Revoke {name}?</span>}
            trigger={
              <button className="ui-button-danger" disabled={action.isBusy} type="button">
                Revoke subscription
              </button>
            }
          />
        ) : null}
      </div>
      {expanded ? (
        <DeliveryHistory
          canRetry={status === "active" && authorized}
          endpoint={endpoint}
          subscriptionId={id}
        />
      ) : null}
    </li>
  );
}

function DeliveryHistory({
  canRetry,
  endpoint,
  subscriptionId,
}: {
  canRetry: boolean;
  endpoint: string;
  subscriptionId: string;
}) {
  const [page, setPage] = useState<DeliveryPage | null>(null);
  const [cursor, setCursor] = useState<string>();
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [replayId, setReplayId] = useState<string | null>(null);

  const getDeliveries = useCallback(
    (cursor?: string) => {
      const query = new URLSearchParams({ subscriptionId });
      if (cursor) query.set("cursor", cursor);
      return requestAccess(`${endpoint}?${query}`, deliveryLoadError);
    },
    [endpoint, subscriptionId],
  );
  const showPage = useCallback((result: DeliveryPage, [cursor]: [string?]) => {
    if (
      !Array.isArray(result.deliveries) ||
      (result.nextCursor !== null && typeof result.nextCursor !== "string")
    )
      throw new Error(deliveryLoadError);
    setPage(result);
    setCursor(cursor);
  }, []);
  const clearPage = useCallback((_message: string, _error: unknown, [cursor]: [string?]) => {
    setPage(null);
    setCursor(cursor);
  }, []);

  const read = useApiAction<DeliveryPage, [string?]>({
    call: getDeliveries,
    errorText: deliveryLoadError,
    onSuccess: showPage,
    onError: clearPage,
    setFlashMessage: setFeedback,
  });
  const loadDeliveryPage = read.run;
  useEffect(() => {
    void loadDeliveryPage();
  }, [loadDeliveryPage]);
  const retryUnavailable =
    "Couldn’t confirm the delivery was queued. Refresh deliveries before trying again.";
  const retry = useApiAction<{ queued?: unknown }, [string]>({
    call: (deliveryId) =>
      requestAccess(endpoint, retryUnavailable, { action: "retry", deliveryId }),
    errorText: retryUnavailable,
    onSuccess: async ({ queued }) => {
      if (queued !== true) throw new Error(retryUnavailable);
      setReplayId(null);
      await read.run(cursor);
    },
    successText: "Delivery queued.",
    setFlashMessage: setFeedback,
  });

  return (
    <section aria-label="Delivery history" className="space-y-3 border-t border-border pt-3">
      <InlineActionMessage message={replayId ? null : feedback} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold">Delivery history</h4>
        <div className="flex flex-wrap gap-2">
          <button
            className="ui-button"
            disabled={read.isBusy || retry.isBusy}
            onClick={() => {
              setFeedback(null);
              void read.run(cursor);
            }}
            type="button"
          >
            <ActionButtonLabel
              idle={page ? "Refresh deliveries" : "Load deliveries"}
              pending={read.isBusy}
              pendingLabel="Loading…"
            />
          </button>
          {cursor ? (
            <button
              className="ui-button"
              disabled={read.isBusy || retry.isBusy}
              onClick={() => void read.run()}
              type="button"
            >
              Newest deliveries
            </button>
          ) : null}
          {page?.nextCursor ? (
            <button
              className="ui-button"
              disabled={read.isBusy || retry.isBusy}
              onClick={() => void read.run(page.nextCursor ?? undefined)}
              type="button"
            >
              Older deliveries
            </button>
          ) : null}
        </div>
      </div>
      {page && page.deliveries.length === 0 ? (
        <p className="type-secondary text-muted">
          {cursor ? "No older deliveries." : "No deliveries yet."}
        </p>
      ) : null}
      {page?.deliveries.length ? (
        <ul className="divide-y divide-border">
          {page.deliveries.map((delivery) => {
            const unconfirmed = delivery.status === "unknown" || delivery.has_unknown_outcome;
            return (
              <li
                className="grid min-w-0 items-start gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4"
                key={delivery.id}
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-sm font-medium">
                      {factoryOutboundEventLabels[delivery.event_type]}
                    </span>
                    <span className="type-secondary text-muted">
                      {deliveryLabels[delivery.status]}
                    </span>
                  </p>
                  <p className="type-secondary text-muted">
                    {delivery.attempt_count} {delivery.attempt_count === 1 ? "attempt" : "attempts"}
                    {delivery.last_http_status ? ` · HTTP ${delivery.last_http_status}` : ""}
                    {" · "}
                    <GovernanceTime value={delivery.created_at} />
                  </p>
                  {delivery.has_unknown_outcome && delivery.status !== "unknown" ? (
                    <p className="type-secondary text-muted">Earlier attempt unconfirmed.</p>
                  ) : null}
                  {unconfirmed && <p className="type-secondary text-muted">{unconfirmedWarning}</p>}
                  {delivery.next_attempt_at ? (
                    <p className="type-secondary text-muted">
                      Next attempt <GovernanceTime value={delivery.next_attempt_at} />
                    </p>
                  ) : null}
                  <details>
                    <summary className="type-secondary w-fit cursor-pointer rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-accent">
                      Event ID
                    </summary>
                    <CopyGovernanceId label="Event ID" value={delivery.event_id} />
                  </details>
                </div>
                {canRetry && delivery.retryable ? (
                  unconfirmed ? (
                    <div>
                      <DestructiveConfirmationDialog
                        actionLabel="Queue replay"
                        cancelLabel="Don’t replay"
                        description={`${unconfirmedWarning} Check its logs by event ID before replaying. If you replay it, the receiver should ignore duplicates with the same ID.`}
                        errorMessage={feedback?.kind === "error" ? feedback.text : null}
                        onConfirm={() => void retry.run(delivery.id)}
                        onOpenChange={(open) => {
                          setFeedback(null);
                          setReplayId(open ? delivery.id : null);
                        }}
                        open={replayId === delivery.id}
                        pending={retry.isBusy}
                        pendingLabel="Queuing…"
                        title="Replay an unconfirmed delivery?"
                        trigger={
                          <button
                            className="ui-button"
                            disabled={retry.isBusy || read.isBusy}
                            type="button"
                          >
                            Review replay<span className="sr-only"> for {delivery.event_id}</span>
                          </button>
                        }
                      >
                        <div className="mt-3 type-secondary text-muted">
                          <CopyGovernanceId label="Event ID" value={delivery.event_id} />
                        </div>
                      </DestructiveConfirmationDialog>
                    </div>
                  ) : (
                    <button
                      className="ui-button"
                      disabled={retry.isBusy || read.isBusy}
                      onClick={() => {
                        setFeedback(null);
                        void retry.run(delivery.id);
                      }}
                      type="button"
                    >
                      Retry delivery<span className="sr-only"> for {delivery.event_id}</span>
                    </button>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
