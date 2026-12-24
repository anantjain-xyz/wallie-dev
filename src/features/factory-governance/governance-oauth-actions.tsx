"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { GovernanceSelect } from "./governance-fields";
import { GlassFill } from "@/components/ui/glass";
import type { GovernanceOAuthData } from "@/features/factory-governance/governance-oauth-data";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  factoryCommandLabels,
  factoryCommandScopeSchema,
} from "@/lib/factory-machine-tokens/contracts";
import {
  registerFactoryOAuthClientSchema,
  type FactoryOAuthManagementCommand,
} from "@/lib/factory-oauth/management-contracts";

async function post(
  workspaceId: string,
  command: FactoryOAuthManagementCommand,
  unconfirmed: string,
) {
  const response = await fetch(`/api/workspaces/${workspaceId}/oauth-clients`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command),
  }).catch(() => null);
  if (
    !response ||
    response.status >= 500 ||
    (response.ok &&
      !(await response
        .clone()
        .json()
        .catch(() => null)))
  ) {
    throw new Error(unconfirmed);
  }
  return response;
}

const registrationErrors = {
  name: "Enter a client name using 1 to 120 characters without control characters.",
  redirectUris: "Enter 1 to 10 distinct, valid redirect URIs, one per line.",
  bindings: "Choose execution grants for 1 to 20 factories.",
  scopes:
    "Choose at least one permission allowed by the execution grant for each selected factory.",
};

const registrationUnconfirmed =
  "Couldn’t confirm registration. Reload Settings and check OAuth clients before trying again.";

export function RegisterOAuthClient({
  options,
  workspaceId,
}: {
  options: GovernanceOAuthData["grantOptions"];
  workspaceId: string;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const [fieldError, setFieldError] = useState<keyof typeof registrationErrors | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const selected = options.flatMap((factory) => {
    const grant = factory.choices.find((choice) => choice.id === selection[factory.id]);
    return grant ? [{ factory, grant }] : [];
  });
  const action = useApiAction<{ client: { id: string } }, [FactoryOAuthManagementCommand]>({
    call: (command) => post(workspaceId, command, registrationUnconfirmed),
    errorText: registrationUnconfirmed,
    successText: "OAuth client registered.",
    onError: (_message, error) => {
      if (error instanceof Error && error.message === registrationUnconfirmed) {
        setUnconfirmed(true);
        setFeedback({ kind: "error", text: registrationUnconfirmed });
      }
    },
    onSuccess: ({ client }) => {
      if (typeof client?.id !== "string" || !client.id) throw new Error(registrationUnconfirmed);
      setSelection({});
      form.current?.reset();
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (unconfirmed) return;
    setFeedback(null);
    setFieldError(null);
    const fields = new FormData(event.currentTarget);
    const command = registerFactoryOAuthClientSchema.safeParse({
      action: "register",
      name: fields.get("name"),
      redirectUris: String(fields.get("redirectUris") ?? "")
        .split(/\r?\n/)
        .map((uri) => uri.trim())
        .filter(Boolean),
      scopes: fields.getAll("scope"),
      bindings: selected.map(({ factory, grant }) => ({
        factoryId: factory.id,
        executionGrantId: grant.id,
        executionGrantVersion: grant.version,
      })),
    });
    if (!command.success) {
      const key = command.error.issues[0]?.path[0];
      if (typeof key === "string" && Object.hasOwn(registrationErrors, key)) {
        setFieldError(key as keyof typeof registrationErrors);
      } else {
        setFeedback({ kind: "error", text: "Check the registration fields before saving." });
      }
      return;
    }
    const { scopes } = command.data;
    if (selected.some(({ grant }) => !grant.scopes.some((scope) => scopes.includes(scope)))) {
      setFieldError("scopes");
      return;
    }
    void action.run(command.data);
  }

  function fieldMessage(field: keyof typeof registrationErrors) {
    return fieldError === field ? (
      <p className="type-secondary text-danger" id={`${id}-${field}`} role="alert">
        {registrationErrors[field]}
      </p>
    ) : null;
  }

  if (!options.length) {
    return (
      <p className="type-secondary text-muted">
        Approve a factory execution grant with at least one command permission before registering a
        client.
      </p>
    );
  }

  return (
    <details className="group/registration">
      <summary
        aria-disabled={action.isBusy || undefined}
        className="ui-button-primary min-h-11 w-fit list-none group-open/registration:border-border group-open/registration:bg-sheet group-open/registration:text-foreground sm:min-h-9 [&::-webkit-details-marker]:hidden"
        onClick={(event) => {
          if (action.isBusy) event.preventDefault();
        }}
      >
        <GlassFill />
        <span className="group-open/registration:hidden">Register OAuth client</span>
        <span className="hidden group-open/registration:inline">OAuth client registration</span>
      </summary>
      <form className="ui-sheet mt-2 min-w-0 space-y-4 p-3 sm:p-4" onSubmit={submit} ref={form}>
        <InlineActionMessage message={feedback} />
        <fieldset className="min-w-0 space-y-4" disabled={action.isBusy}>
          <legend className="sr-only">OAuth client registration</legend>
          <label className="block min-w-0 space-y-1.5">
            <span className="type-label text-foreground">Client name</span>
            <input
              aria-describedby={fieldError === "name" ? `${id}-name` : undefined}
              aria-invalid={fieldError === "name" || undefined}
              autoComplete="off"
              className="ui-input"
              name="name"
              maxLength={120}
              required
            />
          </label>
          {fieldMessage("name")}
          <div className="min-w-0 space-y-1.5">
            <label className="block min-w-0 space-y-1.5">
              <span className="type-label text-foreground">Redirect URIs</span>
              <textarea
                aria-describedby={`${id}-redirect-hint${fieldError === "redirectUris" ? ` ${id}-redirectUris` : ""}`}
                aria-invalid={fieldError === "redirectUris" || undefined}
                autoComplete="off"
                className="ui-input min-h-20"
                name="redirectUris"
                rows={3}
                required
                spellCheck={false}
              />
            </label>
            <p className="type-secondary text-muted" id={`${id}-redirect-hint`}>
              Enter up to 10 exact redirect URIs, one per line.
            </p>
            {fieldMessage("redirectUris")}
          </div>
          <fieldset
            aria-describedby={fieldError === "bindings" ? `${id}-bindings` : undefined}
            className="grid min-w-0 gap-3 sm:grid-cols-2"
          >
            <legend className="type-label mb-2 text-foreground">Factory execution grants</legend>
            {options.map((factory) => (
              <GovernanceSelect
                choices={factory.choices}
                emptyOption={{ label: "No access", value: "" }}
                key={factory.id}
                label={`${factory.name} execution grant`}
                labelClassName="type-label text-foreground [overflow-wrap:anywhere]"
                onValueChange={(value) => {
                  setSelection((current) => ({ ...current, [factory.id]: value }));
                }}
                search
                value={selection[factory.id] ?? ""}
                wrap
              />
            ))}
            {fieldMessage("bindings")}
          </fieldset>
          <fieldset
            aria-describedby={fieldError === "scopes" ? `${id}-scopes` : undefined}
            className="grid min-w-0 gap-x-5 gap-y-2 sm:grid-cols-2 [&>[role=alert]]:col-span-full"
          >
            <legend className="mb-2 type-label text-foreground">App permissions</legend>
            {factoryCommandScopeSchema.options.map((scope) => (
              <label className="flex items-start gap-2 text-sm text-foreground" key={scope}>
                <input
                  className="mt-0.5"
                  disabled={!selected.some(({ grant }) => grant.scopes.includes(scope))}
                  name="scope"
                  type="checkbox"
                  value={scope}
                />
                {factoryCommandLabels[scope]}
              </label>
            ))}
            {fieldMessage("scopes")}
          </fieldset>
          <Button
            className="ui-button-primary min-h-11 sm:min-h-9"
            disabled={unconfirmed}
            type="submit"
          >
            <ActionButtonLabel
              idle="Register OAuth client"
              pending={action.isBusy}
              pendingLabel="Registering…"
            />
          </Button>
        </fieldset>
      </form>
    </details>
  );
}

export function RevokeOAuthAccess({
  authorizer,
  command,
  factories,
  name,
  workspaceId,
}: {
  authorizer?: string;
  command: Exclude<FactoryOAuthManagementCommand, { action: "register" }>;
  factories?: string[];
  name: string;
  workspaceId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<FlashMessage | null>(null);
  const registration = command.action === "revoke-client";
  const label = registration ? "Revoke registration" : "Disconnect app";
  const unconfirmed =
    "Couldn’t confirm the change. Reload Settings and check this access before trying again.";
  const action = useApiAction<{ revoked: true }>({
    call: () => post(workspaceId, command, unconfirmed),
    errorText: unconfirmed,
    onSuccess: (receipt) => {
      if (receipt.revoked !== true) throw new Error(unconfirmed);
      setOpen(false);
      router.refresh();
    },
    setFlashMessage: setFeedback,
  });

  return (
    <DestructiveConfirmationDialog
      actionLabel={label}
      cancelLabel={registration ? "Keep registration" : "Keep connection"}
      description={
        registration
          ? "This revokes the workspace registration and disconnects this app for every member and linked factory."
          : factories?.length
            ? "This connection loses access to all factories listed below. Other connections to the app are unchanged."
            : "This connection loses its Wallie access. Other connections to the app are unchanged."
      }
      errorMessage={feedback?.text}
      onConfirm={() => void action.run()}
      onOpenChange={(value) => {
        setOpen(value);
        setFeedback(null);
      }}
      open={open}
      pending={action.isBusy}
      pendingLabel={registration ? "Revoking…" : "Disconnecting…"}
      title={registration ? `Revoke registration for ${name}?` : `Disconnect ${name}?`}
      trigger={
        <Button
          aria-label={
            registration
              ? `${label} for ${name}`
              : `${label} ${name}${authorizer ? ` for ${authorizer}` : ""}`
          }
          className="ui-button min-h-11 sm:min-h-9"
          type="button"
        >
          {label}
        </Button>
      }
    >
      {!registration && authorizer ? (
        <p className="type-secondary text-muted [overflow-wrap:anywhere]">
          Authorized by {authorizer}.
        </p>
      ) : null}
      {factories?.length ? (
        <p className="mt-3 type-secondary text-muted [overflow-wrap:anywhere]">
          Affected factories: {factories.join(", ")}.
        </p>
      ) : null}
    </DestructiveConfirmationDialog>
  );
}
