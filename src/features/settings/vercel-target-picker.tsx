"use client";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import type {
  VercelProjectOption,
  VercelSandboxConnectionPreview,
  VercelSandboxCredentials,
  VercelTeamOption,
} from "@/lib/vercel-sandbox/contracts";

/**
 * Below this the token is still being typed, so the teams lookup waits. It only
 * filters keystrokes: Vercel has issued several token formats (legacy 24
 * characters, longer prefixed ones), so the lookup, not a length rule, decides
 * whether a token is valid.
 */
export const VERCEL_TOKEN_LOOKUP_MIN_LENGTH = 8;
export const VERCEL_TOKEN_LOOKUP_DEBOUNCE_MS = 400;

/** Why a save failed, as the sandbox section reports it back to the form. */
export type VercelSaveFailure = {
  /** The server's error when it is one of the known, secret-free messages. */
  code: string | null;
  message: string;
  status: number;
};

type Props = {
  connection: VercelSandboxConnectionPreview | null;
  disabled: boolean;
  isSaving: boolean;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Resolves with the failure, or null once the connection is saved. */
  onSave: (credentials: VercelSandboxCredentials) => Promise<VercelSaveFailure | null>;
  workspaceId: string;
};

type Scope = "teams" | "projects";
type FieldErrors = Partial<Record<"form" | "projectId" | "teamId" | "token", string>>;

const linkClass = "font-medium underline underline-offset-2 hover:text-foreground";
const manualNotice =
  "This token can’t list its teams and projects here. Enter the IDs from Vercel instead.";

export function VercelTargetPicker({
  connection,
  disabled,
  isSaving,
  onCancel,
  onDirtyChange,
  onSave,
  workspaceId,
}: Props) {
  const ids = {
    project: useId(),
    reason: useId(),
    team: useId(),
    token: useId(),
    tokenHelp: useId(),
  };
  const [token, setToken] = useState("");
  const [teams, setTeams] = useState<VercelTeamOption[] | null>(null);
  const [projects, setProjects] = useState<VercelProjectOption[] | null>(null);
  const [teamId, setTeamId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [manual, setManual] = useState(false);
  const [manualReason, setManualReason] = useState<string | null>(null);
  const [manualTeamId, setManualTeamId] = useState(connection?.teamId ?? "");
  const [manualProjectId, setManualProjectId] = useState(connection?.projectId ?? "");
  const [savedUnavailable, setSavedUnavailable] = useState(false);
  const [pending, setPending] = useState<Scope | null>(null);
  const [lookupError, setLookupError] = useState<Scope | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const requestRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const team = teams?.find((item) => item.id === teamId);
  const dirty =
    token.length > 0 ||
    manualTeamId !== (connection?.teamId ?? "") ||
    manualProjectId !== (connection?.projectId ?? "");

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  useEffect(
    () => () => {
      requestRef.current?.abort();
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  function clearError(field: keyof FieldErrors) {
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  function cancelLookup() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    requestRef.current?.abort();
    setPending(null);
    setLookupError(null);
  }

  function resetLookup() {
    cancelLookup();
    setSavedUnavailable(false);
    setTeams(null);
    setProjects(null);
    setTeamId("");
    setProjectId("");
  }

  function openManual(reason: string | null, target?: { projectId?: string; teamId?: string }) {
    resetLookup();
    setManual(true);
    setManualReason(reason);
    if (target?.teamId) setManualTeamId(target.teamId);
    if (target?.projectId) setManualProjectId(target.projectId);
  }

  async function lookup<T>(
    scope: Scope,
    lookupToken: string,
    nextTeamId: string | undefined,
    onResult: (items: T[]) => void,
  ) {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setPending(scope);
    setLookupError(null);
    setErrors({});
    const fallback =
      scope === "teams"
        ? "Couldn’t load teams for this token. Check the token, or enter IDs instead."
        : "Couldn’t load this team’s projects. Try again, or enter IDs instead.";
    try {
      const response = await fetch(
        `/api/workspaces/${workspaceId}/sandbox-connections/vercel/targets`,
        {
          body: JSON.stringify({ token: lookupToken, teamId: nextTeamId }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
          signal: controller.signal,
        },
      );
      const body = (await response.json().catch(() => null)) as
        | ({ error?: string } & Partial<Record<Scope, T[]>>)
        | null;
      if (controller.signal.aborted) return;
      if (response.status === 422) {
        // The token works for some calls but can't list targets: the IDs route still can.
        openManual(manualNotice, { teamId: nextTeamId });
        return;
      }
      const items = body?.[scope];
      if (!response.ok || !Array.isArray(items)) {
        // Copy is chosen here, never echoed from the response, so the token can't leak into it.
        const message = workspaceActionError(response.status, body) ?? fallback;
        setLookupError(scope);
        setErrors(scope === "teams" ? { token: message } : { teamId: message });
        return;
      }
      onResult(items);
    } catch {
      if (!controller.signal.aborted) {
        setLookupError(scope);
        setErrors(scope === "teams" ? { token: fallback } : { teamId: fallback });
      }
    } finally {
      if (!controller.signal.aborted) setPending(null);
    }
  }

  function chooseTeam(lookupToken: string, nextTeamId: string, keepSavedProject: boolean) {
    setTeamId(nextTeamId);
    setProjectId("");
    setProjects(null);
    setSavedUnavailable(false);
    if (!nextTeamId) {
      cancelLookup();
      setErrors({});
      return;
    }
    void lookup<VercelProjectOption>("projects", lookupToken, nextTeamId, (items) => {
      setProjects(items);
      if (keepSavedProject && connection) {
        const saved = items.find((item) => item.id === connection.projectId);
        setProjectId(saved?.id ?? "");
        setSavedUnavailable(!saved);
      } else if (items.length === 1) {
        setProjectId(items[0]!.id);
      }
    });
  }

  function findTeams(lookupToken: string) {
    resetLookup();
    void lookup<VercelTeamOption>("teams", lookupToken, undefined, (items) => {
      setTeams(items);
      const match = items.find((item) => item.id === connection?.teamId);
      if (match) chooseTeam(lookupToken, match.id, true);
      else if (connection) setSavedUnavailable(true);
      else if (items.length === 1) chooseTeam(lookupToken, items[0]!.id, false);
    });
  }

  function scheduleTeams(nextToken: string) {
    const trimmed = nextToken.trim();
    if (trimmed.length < VERCEL_TOKEN_LOOKUP_MIN_LENGTH) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      findTeams(trimmed);
    }, VERCEL_TOKEN_LOOKUP_DEBOUNCE_MS);
  }

  const trimmedToken = token.trim();
  const target = manual
    ? { teamId: manualTeamId.trim(), projectId: manualProjectId.trim() }
    : { teamId, projectId };
  const blockedReason = connectBlockedReason({
    manual,
    lookupError,
    pending,
    projects,
    target,
    teams,
    token: trimmedToken,
  });
  const canSave = blockedReason === null;

  async function submit() {
    if (!canSave || disabled) return;
    cancelLookup();
    setErrors({});
    const credentials = { ...target, token: trimmedToken };
    const failure = await onSave(credentials);
    if (!failure) return;
    if (failure.status === 422) {
      // Vercel rejected the pair; the IDs are easier to check side by side with Vercel open.
      setManual(true);
      setManualReason(null);
      setManualTeamId(credentials.teamId);
      setManualProjectId(credentials.projectId);
      setTeams(null);
      setProjects(null);
    }
    setErrors(saveFailureErrors(failure));
  }

  const tokenDescribedBy = [ids.tokenHelp, errors.token ? `${ids.token}-error` : null]
    .filter(Boolean)
    .join(" ");

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-1.5">
        <label className="block text-xs font-medium text-foreground" htmlFor={ids.token}>
          Vercel token
        </label>
        <input
          aria-describedby={tokenDescribedBy}
          aria-invalid={errors.token ? true : undefined}
          autoComplete="off"
          className="ui-input"
          disabled={disabled}
          id={ids.token}
          maxLength={4000}
          name="vercel-token"
          onChange={(event) => {
            const next = event.target.value;
            setToken(next);
            setErrors({});
            resetLookup();
            if (!manual) scheduleTeams(next);
          }}
          spellCheck={false}
          type="password"
          value={token}
        />
        <p className="text-xs leading-5 text-muted" id={ids.tokenHelp}>
          <ExternalLink href="https://vercel.com/account/settings/tokens">
            Create a token in Vercel
          </ExternalLink>{" "}
          with its scope set to the team that owns your sandbox project.
          {manual ? null : " Wallie then lists that team’s projects."}
        </p>
        <FieldError id={`${ids.token}-error`} message={errors.token}>
          {lookupError === "teams" ? (
            <button
              className={`${linkClass} text-xs text-danger`}
              disabled={disabled}
              onClick={() => findTeams(trimmedToken)}
              type="button"
            >
              Try again
            </button>
          ) : null}
        </FieldError>
      </div>

      {manual ? (
        <div className="space-y-3">
          {manualReason ? (
            <p className="text-xs leading-5 text-foreground" role="status">
              {manualReason}
            </p>
          ) : null}
          <p className="text-xs leading-5 text-muted">
            In Vercel, copy the{" "}
            <ExternalLink href="https://vercel.com/docs/accounts#find-your-team-id">
              Team ID from Team Settings → General
            </ExternalLink>{" "}
            and the{" "}
            <ExternalLink href="https://vercel.com/docs/project-configuration/general-settings#project-id">
              Project ID from Project Settings → General
            </ExternalLink>
            . Wallie checks that the token can reach the project and list its sandboxes before
            saving.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <TargetIdInput
              disabled={disabled}
              error={errors.teamId}
              label="Team ID"
              name="vercel-team-id"
              onChange={(value) => {
                setManualTeamId(value);
                clearError("teamId");
              }}
              value={manualTeamId}
            />
            <TargetIdInput
              disabled={disabled}
              error={errors.projectId}
              label="Project ID"
              name="vercel-project-id"
              onChange={(value) => {
                setManualProjectId(value);
                clearError("projectId");
              }}
              value={manualProjectId}
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {teams?.length ? (
            <div className="space-y-1.5">
              <SelectField
                aria-describedby={errors.teamId ? `${ids.team}-error` : undefined}
                aria-invalid={errors.teamId ? true : undefined}
                disabled={disabled}
                emptyOption={{ label: "Choose a team", value: "" }}
                label="Team"
                labelClassName="text-xs"
                name="vercel-team"
                onValueChange={(nextTeamId) => {
                  if (nextTeamId !== teamId)
                    chooseTeam(trimmedToken, nextTeamId, nextTeamId === connection?.teamId);
                }}
                options={teams.map((item) => ({
                  label: item.name === item.slug ? item.slug : `${item.name} · ${item.slug}`,
                  value: item.id,
                }))}
                value={teamId}
                wrap
              />
              <FieldError id={`${ids.team}-error`} message={errors.teamId}>
                {lookupError === "projects" && team ? (
                  <button
                    className={`${linkClass} text-xs text-danger`}
                    disabled={disabled}
                    onClick={() =>
                      chooseTeam(trimmedToken, team.id, team.id === connection?.teamId)
                    }
                    type="button"
                  >
                    Load projects again
                  </button>
                ) : null}
              </FieldError>
            </div>
          ) : null}
          {team && projects?.length ? (
            <div className="space-y-1.5">
              <SelectField
                aria-describedby={errors.projectId ? `${ids.project}-error` : undefined}
                aria-invalid={errors.projectId ? true : undefined}
                disabled={disabled}
                emptyOption={{ label: "Choose a project", value: "" }}
                label="Project"
                labelClassName="text-xs"
                name="vercel-project"
                onValueChange={(nextProjectId) => {
                  setProjectId(nextProjectId);
                  clearError("projectId");
                  if (nextProjectId) setSavedUnavailable(false);
                }}
                options={projects.map((item) => ({
                  label: `${item.name} · ${team.slug}`,
                  value: item.id,
                }))}
                value={projectId}
                wrap
              />
              <FieldError id={`${ids.project}-error`} message={errors.projectId} />
            </div>
          ) : null}
          {pending ? (
            <p className="text-xs text-muted" role="status">
              Loading {pending}…
            </p>
          ) : null}
          {teams?.length === 0 || projects?.length === 0 ? (
            <p className="text-xs text-muted" role="status">
              {teams?.length === 0
                ? "No teams found for this token."
                : "No projects found in this team."}{" "}
              Check the token’s scope, or enter the team and project IDs instead.
            </p>
          ) : null}
          {savedUnavailable ? (
            <p className="text-xs text-warning" role="status">
              Saved project unavailable. Your current connection hasn’t changed. Choose a
              replacement or enter IDs instead.
            </p>
          ) : null}
        </div>
      )}

      <button
        aria-expanded={manual}
        className={`${linkClass} text-xs text-muted`}
        disabled={disabled}
        onClick={() => {
          setErrors({});
          if (manual) {
            setManual(false);
            setManualReason(null);
            if (trimmedToken.length >= VERCEL_TOKEN_LOOKUP_MIN_LENGTH) findTeams(trimmedToken);
          } else {
            openManual(null);
          }
        }}
        type="button"
      >
        {manual ? "Choose from your teams instead" : "Enter IDs instead"}
      </button>

      <FieldError id={`${ids.reason}-form`} message={errors.form} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          aria-describedby={blockedReason && !isSaving ? ids.reason : undefined}
          className="ui-button-primary"
          disabled={disabled || !canSave}
          type="submit"
        >
          <ActionButtonLabel
            idle="Connect Vercel Sandbox"
            pending={isSaving}
            pendingLabel="Connecting…"
          />
        </Button>
        {onCancel ? (
          <Button className="ui-button" disabled={disabled} onClick={onCancel} type="button">
            Cancel
          </Button>
        ) : null}
        {blockedReason && !isSaving ? (
          <p className="text-xs text-muted" id={ids.reason}>
            {blockedReason}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** Why "Connect Vercel Sandbox" is disabled, or null when the form is complete. */
function connectBlockedReason(input: {
  lookupError: Scope | null;
  manual: boolean;
  pending: Scope | null;
  projects: VercelProjectOption[] | null;
  target: { projectId: string; teamId: string };
  teams: VercelTeamOption[] | null;
  token: string;
}): string | null {
  if (!input.token) return "Paste a Vercel token to continue.";
  if (input.manual) {
    if (!input.target.teamId) return "Enter the team ID to continue.";
    if (!input.target.projectId) return "Enter the project ID to continue.";
    return null;
  }
  if (input.pending) return `Loading ${input.pending}…`;
  if (input.lookupError === "teams") return "Check the token, or enter IDs instead.";
  if (input.teams === null) {
    return input.token.length < VERCEL_TOKEN_LOOKUP_MIN_LENGTH
      ? "Paste the full token to load your teams."
      : "Loading teams…";
  }
  if (input.teams.length === 0) return "Enter IDs instead to continue.";
  if (!input.target.teamId) return "Choose a team to continue.";
  if (input.projects?.length === 0) return "Choose another team, or enter IDs instead.";
  if (!input.target.projectId) return "Choose a project to continue.";
  return null;
}

/** Places a save failure next to the field it concerns. Messages are never the raw response. */
function saveFailureErrors(failure: VercelSaveFailure): FieldErrors {
  if (failure.code === "Vercel rejected the token or team access.") {
    return { token: failure.message };
  }
  if (failure.code === "Vercel project not found for that team.") {
    return { projectId: failure.message };
  }
  return { form: failure.message };
}

function FieldError({
  children,
  id,
  message,
}: {
  children?: ReactNode;
  id: string;
  message?: string;
}) {
  if (!message) return null;
  const error = (
    <p className="text-xs leading-5 text-danger" id={id} role="alert">
      {message}
    </p>
  );
  if (!children) return error;
  // The recovery action sits beside the message, outside the field's description.
  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      {error}
      {children}
    </div>
  );
}

function ExternalLink({ children, href }: { children: ReactNode; href: string }) {
  return (
    <a className={linkClass} href={href} rel="noreferrer" target="_blank">
      {children}
      <ArrowUpRightIcon className="-me-0.5 ms-0.5 inline-block size-3.5 align-[-0.2em]" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function TargetIdInput({
  disabled,
  error,
  label,
  name,
  onChange,
  value,
}: {
  disabled: boolean;
  error?: string;
  label: string;
  name: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium text-foreground" htmlFor={id}>
        {label}
      </label>
      <input
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={error ? true : undefined}
        autoComplete="off"
        className="ui-input"
        disabled={disabled}
        id={id}
        maxLength={128}
        name={name}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        value={value}
      />
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}
