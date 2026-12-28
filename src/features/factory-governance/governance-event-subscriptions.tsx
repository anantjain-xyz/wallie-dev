"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { CopyableValue } from "@/components/ui/copyable-value";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { BlockedNote, EmptyState } from "@/components/ui/page-sections";
import { Status, type StatusValue } from "@/components/ui/status";
import { requestAccess } from "./access-request";
import { AccessFormSection } from "./access-section";
import { GovernanceSelect } from "./governance-fields";
import { OneTimeSecret } from "./one-time-secret";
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

const subscriptionStatuses = {
  Active: "healthy",
  "Authorization unavailable": "blocked",
  "Awaiting verification": "needs_attention",
  Revoked: "canceled",
} as const satisfies Record<string, StatusValue>;

const deliveryStatuses = {
  queued: "queued",
  claimed: "running",
  sending: "running",
  delivered: "healthy",
  failed: "failed",
  unknown: "needs_attention",
  revoked: "canceled",
} as const satisfies Record<keyof typeof deliveryLabels, StatusValue>;

function subscriptionStatus({ authorized, status }: Subscription) {
  return status === "revoked"
    ? "Revoked"
    : !authorized
      ? "Authorization unavailable"
      : status === "pending"
        ? "Awaiting verification"
        : "Active";
}

export function GovernanceEventSubscriptions({
  data,
  endpoint,
}: {
  data: SubscriptionSettings | null;
  endpoint: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  // The new subscription's signing secret lives here, not in the form, so it
  // stays on screen until Done even if a refresh leaves nothing to create with.
  const [issued, setIssued] = useState<{ endpoint: string; value: string } | null>(null);
  const signingSecret = issued?.endpoint === endpoint ? issued.value : null;
  const subscriptions = data?.subscriptions ?? [];
  const canCreate = Boolean(data?.authorizations.length);

  return (
    <AccessFormSection
      actionLabel="Add subscription"
      description="Signed webhooks Wallie sends when sessions, runs and reviews change."
      form={
        signingSecret || (data && canCreate) ? (
          <div className="min-w-0 space-y-4">
            {signingSecret ? (
              <OneTimeSecret
                copiedText="Signing secret copied."
                copyFailedText="Select and copy the signing secret manually."
                copyLabel="Copy secret"
                label="Signing secret"
                onDone={() => setIssued(null)}
                sentence="Subscription created. Save this signing secret in your receiver now. Wallie won’t show it again after you select Done."
                value={signingSecret}
              >
                <p className="type-secondary text-muted">
                  Then return the challenge in the endpoint’s{" "}
                  <code translate="no">Wallie-Verification</code> response header and select Verify
                  endpoint on the subscription.
                </p>
              </OneTimeSecret>
            ) : null}
            {data && canCreate ? (
              <EventSubscriptionForm
                key={endpoint}
                authorizations={data.authorizations}
                endpoint={endpoint}
                onCreated={setIssued}
                secretShown={Boolean(signingSecret)}
              />
            ) : null}
          </div>
        ) : null
      }
      holdOpen={Boolean(signingSecret)}
      id="event-subscriptions"
      initiallyOpen={!subscriptions.length}
      primary={!subscriptions.length}
      title="Event subscriptions"
    >
      {!data ? (
        <p className="type-secondary p-4 text-muted sm:p-5">
          Couldn’t load event subscriptions. Reload this page to try again.
        </p>
      ) : (
        <>
          {!canCreate ? (
            <div className="min-w-0 p-4 sm:p-5">
              <BlockedNote href="#machine-tokens" linkLabel="Go to Machine tokens">
                Needs a machine token or app connection with the Read sessions permission.
              </BlockedNote>
            </div>
          ) : null}
          {subscriptions.length ? (
            <ul aria-label="Event subscriptions" className="divide-y divide-border">
              {subscriptions.map((subscription) => (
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
          ) : canCreate ? (
            <EmptyState
              density="compact"
              description="Subscribe an endpoint to receive signed event payloads as work moves."
              illustration="deliveries-idle"
              surface="embedded"
              title="No event subscriptions yet."
            />
          ) : null}
        </>
      )}
    </AccessFormSection>
  );
}

function EventSubscriptionForm({
  authorizations,
  endpoint,
  onCreated,
  secretShown,
}: {
  authorizations: SubscriptionSettings["authorizations"];
  endpoint: string;
  onCreated: (secret: { endpoint: string; value: string }) => void;
  /** The section is showing a new subscription's signing secret above this form. */
  secretShown: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const shown = useRef(secretShown);
  const [authority, setAuthority] = useState("");
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const unavailable =
    "Couldn’t confirm subscription creation. Reload Access and check the subscriptions before trying again.";
  const action = useApiAction<{ signingSecret?: unknown }, [FactoryEventSubscriptionCommand]>({
    call: (command) => requestAccess(endpoint, unavailable, command),
    errorText: unavailable,
    onSuccess: ({ signingSecret }) => {
      if (typeof signingSecret !== "string" || !signingSecret) throw new Error(unavailable);
      setAuthority("");
      form.current?.reset();
      onCreated({ endpoint, value: signingSecret });
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  useEffect(() => {
    if (shown.current && !secretShown) name.current?.focus();
    shown.current = secretShown;
  }, [secretShown]);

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
    <form className="min-w-0 space-y-4" hidden={secretShown} onSubmit={submit} ref={form}>
      <InlineActionMessage message={secretShown ? null : feedback} />
      <fieldset className="space-y-4" disabled={action.isBusy || secretShown}>
        <legend className="sr-only">Add an event subscription</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block min-w-0 space-y-1.5">
            <span className="type-label text-foreground">Name</span>
            <input className="ui-input" maxLength={120} name="name" ref={name} required />
          </label>
          <label className="block min-w-0 space-y-1.5">
            <span className="type-label text-foreground">Public HTTPS endpoint</span>
            <input className="ui-input" maxLength={2048} name="destination" required type="url" />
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
        <Button className="ui-button ui-button-primary" type="submit">
          <ActionButtonLabel
            idle="Create subscription"
            pending={action.isBusy}
            pendingLabel="Creating…"
          />
        </Button>
      </fieldset>
    </form>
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
  const statusLabel = subscriptionStatus(subscription);

  return (
    <li className="min-w-0 space-y-3 px-4 py-4 sm:px-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-[18rem] space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-foreground [overflow-wrap:anywhere]">{name}</h3>
            <Status compact label={statusLabel} value={subscriptionStatuses[statusLabel]} />
          </div>
          <p className="type-secondary text-muted [overflow-wrap:anywhere]">{endpoint_url}</p>
          <p className="type-secondary text-muted [overflow-wrap:anywhere]">
            {event_types.map((event) => factoryOutboundEventLabels[event]).join(", ")} · Credential:{" "}
            {subscription.credentialLabel ?? "Name unavailable"} (
            {credentialKindLabel(subscription.credential_kind).toLowerCase()})
          </p>
          {status === "pending" && authorized ? (
            <p className="type-secondary text-muted">
              Return the challenge in the endpoint’s <code translate="no">Wallie-Verification</code>{" "}
              response header, then verify.
            </p>
          ) : null}
          {!authorized && status !== "revoked" ? (
            <p className="type-secondary text-muted">
              This subscription can’t be reauthorized. Create a replacement with an eligible
              credential, then verify its endpoint.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status === "pending" && authorized ? (
            <Button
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
            </Button>
          ) : null}
          <Button className="ui-button" aria-expanded={expanded} onClick={onToggle} type="button">
            {expanded ? "Hide deliveries" : "View deliveries"}
            <span className="sr-only"> for {name}</span>
          </Button>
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
                <Button className="ui-button-danger" disabled={action.isBusy} type="button">
                  Revoke subscription
                </Button>
              }
            />
          ) : null}
        </div>
      </div>
      <InlineActionMessage message={confirm ? null : feedback} />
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
      // Shown before the list reloads, so a failed reload can report itself.
      setFeedback({ kind: "success", text: "Delivery queued." });
      await read.run(cursor);
    },
    setFlashMessage: setFeedback,
  });

  return (
    <section aria-label="Delivery history" className="space-y-3 border-t border-border pt-3">
      <InlineActionMessage message={replayId ? null : feedback} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold">Delivery history</h4>
        <div className="flex flex-wrap gap-2">
          <Button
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
          </Button>
          {cursor ? (
            <Button
              className="ui-button"
              disabled={read.isBusy || retry.isBusy}
              onClick={() => void read.run()}
              type="button"
            >
              Newest deliveries
            </Button>
          ) : null}
          {page?.nextCursor ? (
            <Button
              className="ui-button"
              disabled={read.isBusy || retry.isBusy}
              onClick={() => void read.run(page.nextCursor ?? undefined)}
              type="button"
            >
              Older deliveries
            </Button>
          ) : null}
        </div>
      </div>
      {page && page.deliveries.length === 0 ? (
        <EmptyState
          density="compact"
          description={
            cursor
              ? "You’ve reached the oldest delivery for this subscription."
              : "Deliveries will appear here once this subscription starts receiving events."
          }
          illustration={cursor ? "page-end" : "deliveries-idle"}
          surface="embedded"
          title={cursor ? "No older deliveries." : "No deliveries yet."}
        />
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
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-medium">
                      {factoryOutboundEventLabels[delivery.event_type]}
                    </span>
                    <Status
                      compact
                      label={deliveryLabels[delivery.status]}
                      value={deliveryStatuses[delivery.status]}
                    />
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
                </div>
                {canRetry && delivery.retryable ? (
                  unconfirmed ? (
                    <div>
                      <DestructiveConfirmationDialog
                        actionLabel="Queue replay"
                        actionTone="primary"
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
                          <Button
                            className="ui-button"
                            disabled={retry.isBusy || read.isBusy}
                            type="button"
                          >
                            Review replay<span className="sr-only"> for {delivery.event_id}</span>
                          </Button>
                        }
                      >
                        <div className="mt-3 type-secondary text-muted">
                          <CopyableValue label="Event ID" value={delivery.event_id} />
                        </div>
                      </DestructiveConfirmationDialog>
                    </div>
                  ) : (
                    <Button
                      className="ui-button"
                      disabled={retry.isBusy || read.isBusy}
                      onClick={() => {
                        setFeedback(null);
                        void retry.run(delivery.id);
                      }}
                      type="button"
                    >
                      Retry delivery<span className="sr-only"> for {delivery.event_id}</span>
                    </Button>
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
