import { useRouter } from "next/navigation";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { EditableCombobox } from "@/components/ui/editable-combobox";
import { EmptyState } from "@/components/ui/page-sections";
import { SelectField } from "@/components/ui/select";
import {
  archivedFactoryManagementHref,
  factoryListRowHref,
  factoryMembersHref,
} from "@/features/factories/factory-management-links";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { useFactoryManagementGuard } from "@/features/settings/islands/factory-management-navigation";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage, settingsSubheadingClass } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import { useConfirmedValue } from "@/features/settings/use-confirmed-value";
import type { FactoryManagementMember } from "@/features/settings/workspace-factory-management";
import {
  FACTORY_NAME_MAX_LENGTH,
  FACTORY_SLUG_CHANGED,
  FACTORY_SLUG_MAX_LENGTH,
  FACTORY_SLUG_TAKEN,
  factoryNameSchema,
  factorySlugSchema,
} from "@/lib/factories/contracts";
import type { FactoryManagementCommand, FactoryRecord } from "@/lib/factories/scope";

const roleLabel = { manager: "Manager", member: "Member" } as const;
const unconfirmed = "Couldn’t confirm the update. Reload the page before trying again.";
const unconfirmedAccess =
  "Couldn’t confirm the access change. Reload the page before trying again.";
const keepManager = "Assign another factory manager before removing or changing this role.";
const ArchivedReporting = lazy(() =>
  import("@/features/settings/archived-factory-reporting").then(({ ArchivedFactoryReporting }) => ({
    default: ArchivedFactoryReporting,
  })),
);

async function patchFactory(endpoint: string, command: FactoryManagementCommand) {
  const response = await fetch(endpoint, {
    body: JSON.stringify(command),
    headers: { "Content-Type": "application/json" },
    method: "PATCH",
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

type FactoryPanelProps = {
  factory: FactorySelectionOption;
  workspaceId: string;
  workspaceSlug: string;
};

function factoryEndpoint(workspaceId: string, factoryId: string) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/factories/${encodeURIComponent(factoryId)}`;
}

/**
 * Workspace → Factories, for an archived factory: who had access, its reporting
 * controls, and restore. An active factory's members, name, slug and archive are edited on its
 * Factory → Access page, so this panel only points there.
 */
export function WorkspaceFactoryManagementPanel({
  factory,
  members,
  workspaceId,
  workspaceSlug,
}: FactoryPanelProps & { members: FactoryManagementMember[] }) {
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [reportingBusy, setReportingBusy] = useState(false);
  const endpoint = factoryEndpoint(workspaceId, factory.id);

  if (factory.status === "active") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[68ch] flex-[1_1_20rem] type-secondary text-muted">
          This factory’s members, name, slug and archive are managed on its Access page.
        </p>
        <ButtonLink
          className="ui-button min-h-11 sm:min-h-9"
          href={factoryMembersHref(workspaceSlug, factory.id)}
        >
          Open factory access
        </ButtonLink>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FactoryMembers
        archived
        endpoint={endpoint}
        factoryId={factory.id}
        heading
        members={members}
      />
      <ArchivedReportingDisclosure
        busy={reportingBusy}
        disabled={lifecycleBusy}
        factoryId={factory.id}
        onBusyChange={setReportingBusy}
        workspaceId={workspaceId}
      />
      <FactoryLifecycle
        afterHref={factoryListRowHref(workspaceSlug, factory.id)}
        archived
        endpoint={endpoint}
        factory={factory}
        locked={reportingBusy}
        onBusyChange={setLifecycleBusy}
      />
    </div>
  );
}

/** Factory → Access: the people who can use or manage this factory. */
export function FactoryMembersPanel({
  factory,
  members,
  workspaceId,
}: Omit<FactoryPanelProps, "workspaceSlug"> & { members: FactoryManagementMember[] }) {
  return (
    <FactoryMembers
      archived={factory.status === "archived"}
      endpoint={factoryEndpoint(workspaceId, factory.id)}
      factoryId={factory.id}
      members={members}
    />
  );
}

/**
 * Factory → Access: this factory's display name, slug and archive. Archiving the factory being
 * viewed opens its archived panel in Workspace → Factories, where it can be restored.
 */
export function FactoryDetailsPanel({ factory, workspaceId, workspaceSlug }: FactoryPanelProps) {
  const endpoint = factoryEndpoint(workspaceId, factory.id);
  if (factory.status === "archived") {
    return (
      <p className="type-secondary text-muted">
        This factory is archived. Restore it in Workspace → Factories before editing it.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FactoryIdentityField endpoint={endpoint} factory={factory} field="name" />
        {factory.slug ? (
          <FactoryIdentityField endpoint={endpoint} factory={factory} field="slug" />
        ) : null}
      </div>
      {factory.isDefault ? (
        <p className="type-secondary text-muted">The workspace default cannot be archived.</p>
      ) : (
        <FactoryLifecycle
          afterHref={archivedFactoryManagementHref(workspaceSlug, factory.id)}
          archived={false}
          endpoint={endpoint}
          factory={factory}
        />
      )}
    </div>
  );
}

function FactoryLifecycle({
  afterHref,
  archived,
  endpoint,
  factory,
  locked = false,
  onBusyChange,
}: {
  /** Where to go once the server confirms: the factory's place in its new state. */
  afterHref: string;
  archived: boolean;
  endpoint: string;
  factory: FactorySelectionOption;
  locked?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [leaving, startLeaving] = useTransition();
  const statusAction = archived ? "restore" : "archive";
  const statusLabel = archived ? "Restore factory" : "Archive factory";
  const mutation = useApiAction<{ factory: FactoryRecord }, [{ action: "archive" | "restore" }]>({
    call: (command) => patchFactory(endpoint, command),
    errorText: unconfirmed,
    onSuccess: ({ factory: saved }, [command]) => {
      if (
        saved?.id !== factory.id ||
        saved.is_default !== factory.isDefault ||
        saved.status !== (command.action === "archive" ? "archived" : "active")
      ) {
        throw new Error(unconfirmed);
      }
      setOpen(false);
      // The factory moves: an archived factory leaves the Factory area, and a restored one is
      // managed there again. Go where it now lives instead of refreshing a stale view.
      startLeaving(() => router.replace(afterHref));
    },
    setFlashMessage: setMessage,
    successText: (_payload, [command]) =>
      command.action === "archive" ? "Factory archived." : "Factory restored.",
  });
  const working = mutation.isBusy || leaving;
  const navigating = useFactoryManagementGuard(false, working);
  const busy = working || navigating || locked;
  useEffect(() => onBusyChange?.(working), [onBusyChange, working]);

  return (
    <div className="space-y-3 border-t border-border pt-3">
      {!open && <InlineActionMessage message={message} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[68ch] flex-[1_1_20rem] type-secondary text-muted">
          {archived
            ? "This returns the factory to pickers and browse lists. New sessions can start when setup is ready."
            : "This hides the factory from pickers and browse lists and stops new sessions. Session history and access records are kept."}
        </p>
        <DestructiveConfirmationDialog
          actionLabel={statusLabel}
          actionTone={archived ? "primary" : "danger"}
          cancelLabel={archived ? "Keep archived" : "Keep active"}
          description={
            archived
              ? "This returns the factory to pickers and browse lists. New sessions can start when setup is ready. Existing access stays the same."
              : "This hides the factory from pickers and browse lists and stops new sessions. Session history and access records are kept. You can restore it in Workspace → Factories."
          }
          errorMessage={message?.kind === "error" ? message.text : undefined}
          onConfirm={() => void mutation.run({ action: statusAction })}
          onOpenChange={(next) => {
            if (next && busy) return;
            setOpen(next);
            setMessage(null);
          }}
          open={open}
          pending={mutation.isBusy}
          pendingLabel={archived ? "Restoring…" : "Archiving…"}
          title={`${archived ? "Restore" : "Archive"} ${factory.name}?`}
          trigger={
            <Button
              className={
                archived ? "ui-button min-h-11 sm:min-h-9" : "ui-button-danger min-h-11 sm:min-h-9"
              }
              aria-disabled={busy || undefined}
              type="button"
            >
              {statusLabel}
            </Button>
          }
        />
      </div>
    </div>
  );
}

function ArchivedReportingDisclosure({
  busy,
  disabled,
  factoryId,
  onBusyChange,
  workspaceId,
}: {
  busy: boolean;
  disabled: boolean;
  factoryId: string;
  onBusyChange: (busy: boolean) => void;
  workspaceId: string;
}) {
  const [open, setOpen] = useState(false);
  const locked = busy || disabled;
  return (
    <details
      className="border-t border-border"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        aria-disabled={locked || undefined}
        className="min-h-11 cursor-pointer rounded-content px-2 py-3 type-body font-medium marker:text-muted hover:bg-control-muted"
        onClick={(event) => {
          if (locked) event.preventDefault();
        }}
      >
        Reporting
      </summary>
      {open ? (
        <Suspense
          fallback={
            <p className="type-secondary px-4 py-3 text-muted" role="status">
              Loading reporting status…
            </p>
          }
        >
          <ArchivedReporting
            disabled={disabled}
            factoryId={factoryId}
            onBusyChange={onBusyChange}
            workspaceId={workspaceId}
          />
        </Suspense>
      ) : null}
    </details>
  );
}

function FactoryIdentityField({
  endpoint,
  factory,
  field,
}: {
  endpoint: string;
  factory: FactorySelectionOption;
  field: "name" | "slug";
}) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const slugField = field === "slug";
  const [current, setCurrent] = useConfirmedValue(factory[field] ?? "");
  const [draft, setDraft] = useState<{ expected: string; value: string } | null>(null);
  const [recovery, setRecovery] = useState<"stale" | "unconfirmed" | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [, startRefresh] = useTransition();
  // Only an explicit "Discard edit and reload" waits for the server render.
  const [reloading, startReload] = useTransition();
  const value = draft?.value ?? current;
  const conflict = recovery !== null || (draft !== null && draft.expected !== current);
  const feedback =
    conflict && message?.kind !== "error"
      ? {
          kind: "error" as const,
          text: `The factory ${field} changed. Discard your edit to load the saved ${field}.`,
        }
      : message;

  const mutation = useApiAction<
    { factory: FactoryRecord },
    [Extract<FactoryManagementCommand, { action: "rename" | "set-slug" }>]
  >({
    call: async (command) => {
      const response = await patchFactory(endpoint, command);
      if (response.status !== 409) return response;
      if (command.action === "rename") {
        setRecovery("stale");
      } else {
        const payload = (await response
          .clone()
          .json()
          .catch(() => null)) as {
          code?: unknown;
        } | null;
        if (payload?.code === FACTORY_SLUG_CHANGED) setRecovery("stale");
        if (payload?.code === FACTORY_SLUG_TAKEN) {
          setInvalid(true);
          input.current?.focus();
        }
      }
      return response;
    },
    errorText: unconfirmed,
    onError: (_message, error) => {
      if (error instanceof Error && error.message === unconfirmed) setRecovery("unconfirmed");
    },
    onSuccess: ({ factory: saved }, [command]) => {
      if (
        saved?.id !== factory.id ||
        saved.is_default !== factory.isDefault ||
        saved.status !== "active" ||
        (command.action === "rename" ? saved.name !== command.name : saved.slug !== command.slug)
      ) {
        throw new Error(unconfirmed);
      }
      setCurrent((command.action === "rename" ? saved.name : saved.slug) ?? "");
      setDraft(null);
      startRefresh(() => router.refresh());
    },
    setFlashMessage: setMessage,
    successText: slugField ? "Factory slug saved." : "Factory name saved.",
  });
  const navigating = useFactoryManagementGuard(
    conflict || (draft !== null && value !== current),
    mutation.isBusy || reloading,
  );
  const busy = mutation.isBusy || reloading || navigating;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || conflict) return;
    const parsed = (slugField ? factorySlugSchema : factoryNameSchema).safeParse(value);
    if (!parsed.success) {
      setInvalid(true);
      setMessage({ kind: "error", text: parsed.error.issues[0].message });
      input.current?.focus();
      return;
    }
    if (parsed.data === current) {
      setDraft(null);
      setInvalid(false);
      setMessage({ kind: "info", text: "No changes to save." });
      return;
    }
    setInvalid(false);
    setMessage(null);
    void mutation.run(
      slugField
        ? { action: "set-slug", expectedSlug: draft?.expected ?? current, slug: parsed.data }
        : { action: "rename", expectedName: draft?.expected ?? current, name: parsed.data },
    );
  }

  return (
    <form className="min-w-0 space-y-1.5" noValidate onSubmit={save}>
      <label className="block type-label" htmlFor={id}>
        {slugField ? "Factory slug" : "Display name"}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-describedby={slugField ? `${id}-hint ${id}-feedback` : `${id}-feedback`}
          aria-invalid={invalid || conflict || undefined}
          autoCapitalize={slugField ? "none" : undefined}
          autoComplete="off"
          className="ui-input min-h-11 min-w-0 flex-1 sm:min-h-9"
          id={id}
          maxLength={slugField ? FACTORY_SLUG_MAX_LENGTH : FACTORY_NAME_MAX_LENGTH}
          name={field}
          onChange={(event) => {
            setDraft({ expected: draft?.expected ?? current, value: event.currentTarget.value });
            setInvalid(false);
            if (!conflict) setMessage(null);
          }}
          readOnly={busy}
          ref={input}
          required
          spellCheck={slugField ? false : undefined}
          value={value}
        />
        {!conflict ? (
          <Button className="ui-button min-h-11 sm:min-h-9" disabled={busy} type="submit">
            <ActionButtonLabel
              idle={slugField ? "Save slug" : "Save name"}
              pending={mutation.isBusy}
              pendingLabel="Saving…"
            />
          </Button>
        ) : null}
      </div>
      {slugField ? (
        <p className="type-annotation text-muted" id={`${id}-hint`}>
          Shown in the workspace factory list and the factory list API. Changing it won’t break
          factory links. Old slugs stay reserved.
        </p>
      ) : null}
      <div id={`${id}-feedback`}>
        <InlineActionMessage message={feedback} />
      </div>
      {conflict ? (
        <Button
          className="ui-button min-h-11 sm:min-h-9"
          disabled={busy}
          onClick={() => {
            setDraft(null);
            setMessage(null);
            setRecovery(null);
            setInvalid(false);
            startReload(() => router.refresh());
          }}
          type="button"
        >
          Discard edit and reload
        </Button>
      ) : null}
    </form>
  );
}

function withFactoryRole(
  members: FactoryManagementMember[],
  memberId: string,
  factoryRole: FactoryManagementMember["factoryRole"],
) {
  return members.map((member) => (member.id === memberId ? { ...member, factoryRole } : member));
}

function FactoryMembers({
  archived,
  endpoint,
  factoryId,
  heading = false,
  members: serverMembers,
}: {
  archived: boolean;
  endpoint: string;
  factoryId: string;
  /** Settings shows its own subheading; the Access page's section already has one. */
  heading?: boolean;
  members: FactoryManagementMember[];
}) {
  const router = useRouter();
  const id = useId();
  const memberInputId = `${id}-member`;
  const restoreFocus = useRef<HTMLElement | null>(null);
  const focusMember = useRef(false);
  const [memberId, setMemberId] = useState("");
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<"manager" | "member">("member");
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [removing, setRemoving] = useState<FactoryManagementMember | null>(null);
  const [, startRefresh] = useTransition();
  // Granted roles show before the server answers and roll back if it refuses.
  // Removals show once confirmed. Neither waits for the page refresh.
  const [members, setMembers, restoreMembers] = useConfirmedValue(serverMembers);
  const rollback = useRef<FactoryManagementMember[] | null>(null);
  const assigned = members.filter(
    (member): member is FactoryManagementMember & { factoryRole: "manager" | "member" } =>
      member.factoryRole !== null,
  );
  const selectable = members.filter(({ workspaceRole }) => workspaceRole === "member");
  const managers = assigned.filter(({ factoryRole }) => factoryRole === "manager");
  const current = selectable.find(({ id }) => id === memberId);
  const lastManager = managers.length === 1 && managers[0].id === memberId;
  const updatingAccess = current !== undefined && current.factoryRole !== role;
  const filter = search.trim().toLowerCase();
  const memberOptions = selectable
    .filter(({ label }) => label.toLowerCase().includes(filter))
    .map(({ id, label }) => ({ value: id, label }));
  const mutation = useApiAction<
    {
      membership: {
        factory_id: string;
        member_id: string;
        role: string;
        revoked_at: string | null;
      };
    },
    [string, "manager" | "member" | null]
  >({
    call: async (memberId, role) => {
      const response = await fetch(`${endpoint}/members`, {
        body: JSON.stringify(role ? { memberId, role } : { memberId }),
        headers: { "Content-Type": "application/json" },
        method: role ? "POST" : "DELETE",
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
        throw new Error(unconfirmedAccess);
      }
      return response;
    },
    errorText: unconfirmedAccess,
    onError: () => {
      if (rollback.current) restoreMembers(rollback.current);
      rollback.current = null;
    },
    onSuccess: ({ membership }, [memberId, nextRole]) => {
      if (
        membership?.factory_id !== factoryId ||
        membership.member_id !== memberId ||
        (nextRole ? membership.role !== nextRole || membership.revoked_at : !membership.revoked_at)
      ) {
        throw new Error(unconfirmedAccess);
      }
      rollback.current = null;
      setMembers((current) => withFactoryRole(current, memberId, nextRole));
      restoreFocus.current = null;
      focusMember.current = true;
      setRemoving(null);
      setMemberId("");
      setSearch("");
      setRole("member");
      startRefresh(() => router.refresh());
    },
    setFlashMessage: setMessage,
    successText: (_payload, [, role]) =>
      role ? "Factory access saved." : "Factory access removed.",
  });
  const navigating = useFactoryManagementGuard(updatingAccess, mutation.isBusy);
  const busy = mutation.isBusy || navigating;
  useEffect(() => {
    const input = document.getElementById(memberInputId);
    if (input instanceof HTMLInputElement) {
      input.setCustomValidity(search && !current ? "Choose a workspace member from the list." : "");
    }
  }, [archived, current, memberInputId, search]);
  useEffect(() => {
    if (busy || !focusMember.current) return;
    const input = document.getElementById(memberInputId);
    if (
      input instanceof HTMLInputElement &&
      (document.activeElement === document.body || input.form?.contains(document.activeElement))
    ) {
      input.focus({ preventScroll: true });
    }
    focusMember.current = false;
  }, [busy, memberInputId]);

  function saveAccess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !busy &&
      !archived &&
      current &&
      current.factoryRole !== role &&
      (!lastManager || role === "manager")
    ) {
      setMessage(null);
      rollback.current = members;
      setMembers((current) => withFactoryRole(current, memberId, role));
      void mutation.run(memberId, role);
    }
  }

  return (
    <div className="space-y-3">
      {heading ? <h3 className={settingsSubheadingClass}>Factory members</h3> : null}
      <p className="type-secondary text-muted">
        Workspace owners and admins can manage this factory without an assigned role.
      </p>
      {assigned.length ? (
        <ul className="divide-y divide-border rounded-content border border-border">
          {assigned.map((member) => (
            <li
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
              key={member.id}
            >
              <span className="col-span-2 min-w-0 type-body [overflow-wrap:anywhere] sm:col-span-1">
                {member.label}
              </span>
              <span className="type-label text-muted">{roleLabel[member.factoryRole]}</span>
              {!archived &&
              member.workspaceRole === "member" &&
              !(member.factoryRole === "manager" && managers.length === 1) ? (
                <Button
                  aria-label={`Remove factory access for ${member.label}`}
                  className="ui-button min-h-11 sm:min-h-9"
                  disabled={busy}
                  onClick={(event) => {
                    restoreFocus.current = event.currentTarget;
                    setRemoving(member);
                    setMessage(null);
                  }}
                  type="button"
                >
                  Remove access
                </Button>
              ) : null}
              {!archived && member.factoryRole === "manager" && managers.length === 1 ? (
                <p className="col-span-full type-secondary text-muted">{keepManager}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          density="compact"
          description={
            archived
              ? "Restore the factory to assign members."
              : "Add a workspace member below to give them access to this factory."
          }
          illustration="shield-idle"
          surface="embedded"
          title="No members assigned"
        />
      )}
      {archived ? (
        <p className="type-secondary text-muted">Restore the factory to change access.</p>
      ) : (
        <form
          className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(7rem,1fr)_auto]"
          onSubmit={saveAccess}
        >
          <input disabled={busy} name="memberId" type="hidden" value={current?.id ?? ""} />
          <div className="col-span-2 min-w-0 space-y-1.5 sm:col-span-1">
            <label className="block type-label" htmlFor={memberInputId}>
              Workspace member
            </label>
            <EditableCombobox
              className="min-h-11 sm:min-h-9"
              disabled={busy}
              id={memberInputId}
              listboxLabel="Workspace members"
              onBlur={() => setSearch("")}
              onFocus={(event) => {
                if (focusMember.current) event.preventDefault();
              }}
              onOptionSelect={({ value }) => {
                setMemberId(value);
                setSearch("");
                setRole(selectable.find(({ id }) => id === value)?.factoryRole ?? "member");
              }}
              onValueChange={(value) => {
                setMemberId("");
                setRole("member");
                setSearch(value);
              }}
              options={memberOptions}
              placeholder="Search or select…"
              preventUnmatchedEnter
              required
              selectedValue={current?.id}
              spellCheck={false}
              status={
                memberOptions.length === 0
                  ? selectable.length === 0
                    ? "No eligible workspace members."
                    : "No matching members."
                  : undefined
              }
              value={current?.label ?? search}
            />
          </div>
          <SelectField
            aria-describedby={current ? `${id}-role-help` : undefined}
            disabled={busy}
            label="Factory role"
            labelClassName="type-label"
            name="role"
            onValueChange={(value) => {
              if (value === "manager" || (value === "member" && !lastManager)) setRole(value);
            }}
            options={[
              { label: "Member", value: "member", disabled: lastManager },
              { label: "Manager", value: "manager" },
            ]}
            triggerClassName="min-h-11 sm:min-h-9"
            value={role}
          />
          <Button
            className="ui-button min-h-11 sm:min-h-9"
            disabled={busy || !current || current.factoryRole === role}
            type="submit"
          >
            <ActionButtonLabel
              idle={current?.factoryRole ? "Save role" : "Grant access"}
              pending={mutation.isBusy && !removing}
              pendingLabel="Saving…"
            />
          </Button>
          {current ? (
            <p className="col-span-full type-secondary text-muted" id={`${id}-role-help`}>
              {lastManager
                ? keepManager
                : "Member: access this factory. Manager: also manage this factory’s access."}
            </p>
          ) : null}
        </form>
      )}
      {!removing && <InlineActionMessage message={message} />}
      <DestructiveConfirmationDialog
        actionLabel="Remove factory access"
        cancelLabel="Keep access"
        description="They’ll lose access to this factory only. Their workspace membership and other factory access stay the same."
        errorMessage={message?.kind === "error" ? message.text : undefined}
        onConfirm={() => {
          if (removing) void mutation.run(removing.id, null);
        }}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(null);
            setMessage(null);
          }
        }}
        open={Boolean(removing)}
        pending={mutation.isBusy}
        pendingLabel="Removing access…"
        restoreFocusRef={restoreFocus}
        title={`Remove access for ${removing?.label ?? ""}?`}
      />
    </div>
  );
}
