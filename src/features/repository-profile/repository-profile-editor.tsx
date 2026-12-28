"use client";

import { useState, type ChangeEvent, type FocusEvent, type RefObject } from "react";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import { MAX_ENV_KEY_SUGGESTIONS } from "@/lib/repo-inference/limits";

type ProfileHintKind = "framework" | "language" | "package";

export function RepositorySwitchDialog({
  dirty,
  onConfirm,
  onOpenChange,
  open,
  restoreFocusRef,
  setupCompleted,
}: {
  dirty: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  restoreFocusRef: RefObject<HTMLElement | null>;
  setupCompleted: boolean;
}) {
  return (
    <DestructiveConfirmationDialog
      actionLabel="Change repository"
      cancelLabel={dirty ? "Keep editing" : "Keep repository"}
      description={
        <>
          {setupCompleted
            ? "Sessions can still start. Before they run in the new repository, save its setup commands and run its sandbox check."
            : "Changing repositories clears progress for repository setup, agent settings, and verification. Saved settings aren’t deleted."}
          {dirty ? " Unsaved repository edits will be lost." : ""}
        </>
      }
      onConfirm={onConfirm}
      onOpenChange={onOpenChange}
      open={open}
      pending={false}
      pendingLabel="Changing repository…"
      restoreFocusRef={restoreFocusRef}
      title="Change the setup repository?"
    />
  );
}

const profileHintLabel: Record<ProfileHintKind, string> = {
  framework: "Framework",
  language: "Language",
  package: "Package manager",
};

function ProfileHint({ kind, value }: { kind: ProfileHintKind; value: string }) {
  const label = `${profileHintLabel[kind]}: ${value}`;

  return (
    <MetadataItem
      aria-label={label}
      className="flex gap-1 border-0 py-0"
      label={profileHintLabel[kind]}
      value={value}
    />
  );
}

function splitList(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function joinList(value: readonly string[]) {
  return value.join("\n");
}

function commandValue(text: string): string | null {
  return text.trim() || null;
}

/**
 * Keeps the text as typed while the draft holds its normalized value. Showing the
 * normalized value back would remove each trailing space, comma or newline on the
 * keystroke that enters it. The typed text gives way when focus leaves the field or
 * the draft value changes elsewhere, such as after an analysis or Cancel.
 */
function useTypedText<T>(input: {
  format: (value: T) => string;
  onChange: (value: T) => void;
  parse: (text: string) => T;
  value: T;
}) {
  const { format, onChange, parse, value } = input;
  const [typed, setTyped] = useState<string | null>(null);
  const formatted = format(value);

  return {
    onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Switching tab or window also blurs the field, but it stays the active element.
      if (document.activeElement !== event.currentTarget) setTyped(null);
    },
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setTyped(event.target.value);
      onChange(parse(event.target.value));
    },
    value: typed !== null && format(parse(typed)) === formatted ? typed : formatted,
  };
}

function CommandField({
  label,
  onChange,
  placeholder,
  value,
}: {
  label: string;
  onChange: (value: string | null) => void;
  placeholder?: string;
  value: string | null;
}) {
  const field = useTypedText({
    format: (command) => command ?? "",
    onChange,
    parse: commandValue,
    value,
  });

  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-muted">{label}</span>
      <input className="ui-input w-full" placeholder={placeholder} {...field} />
    </label>
  );
}

function ListField({
  className,
  hint,
  label,
  onChange,
  value,
}: {
  className: string;
  hint?: string;
  label: string;
  onChange: (value: string[]) => void;
  value: string[];
}) {
  const field = useTypedText({ format: joinList, onChange, parse: splitList, value });

  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-muted">{label}</span>
      <textarea className={`ui-textarea w-full ${className}`} {...field} />
      {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
    </label>
  );
}

export function RepositoryProfileEditor({
  canManage,
  dirty = false,
  heading = "Repository profile",
  isAnalyzing,
  isSaving,
  onCancel,
  onChange,
  onInfer,
  onSave,
  profile,
  saveEmphasis = "primary",
  saveLabel = "Save profile",
}: {
  canManage: boolean;
  dirty?: boolean;
  /** The editor's title; null when the surrounding section already names it. */
  heading?: string | null;
  isAnalyzing: boolean;
  isSaving: boolean;
  /** Shows Cancel, for an editor opened over saved values. */
  onCancel?: () => void;
  onChange: (profile: RepositoryProfileState, dirty?: boolean) => void;
  onInfer: () => void;
  onSave: () => void;
  profile: RepositoryProfileState;
  /** Secondary while another action on the page is the next step. */
  saveEmphasis?: "primary" | "secondary";
  saveLabel?: string;
}) {
  const actionsDisabled = isAnalyzing || isSaving;
  const [confirmAnalyze, setConfirmAnalyze] = useState(false);

  function update<K extends keyof RepositoryProfileState>(
    key: K,
    value: RepositoryProfileState[K],
  ) {
    onChange({ ...profile, [key]: value, inferenceConfidence: "manual" }, true);
  }

  return (
    <div className="min-w-0 pt-2">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {heading ? (
            <h3 className="text-[14px] font-semibold text-foreground">{heading}</h3>
          ) : null}
          <MetadataList className={heading ? "mt-2" : undefined} variant="compact">
            {profile.packageManager ? (
              <ProfileHint kind="package" value={profile.packageManager} />
            ) : null}
            {profile.languageHints.map((hint) => (
              <ProfileHint kind="language" key={hint} value={hint} />
            ))}
            {profile.frameworkHints.map((hint) => (
              <ProfileHint kind="framework" key={hint} value={hint} />
            ))}
          </MetadataList>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <DestructiveConfirmationDialog
            actionDisabled={!canManage || actionsDisabled}
            actionLabel="Analyze again"
            cancelLabel="Keep editing"
            description="A new analysis replaces the edits you haven’t saved."
            onConfirm={() => {
              setConfirmAnalyze(false);
              onInfer();
            }}
            onOpenChange={setConfirmAnalyze}
            open={confirmAnalyze}
            pending={false}
            pendingLabel="Analyzing…"
            title="Replace unsaved repository edits?"
            trigger={
              dirty ? (
                <Button
                  className="ui-button"
                  disabled={!canManage || actionsDisabled}
                  type="button"
                >
                  <ActionButtonLabel
                    idle="Analyze again"
                    pending={isAnalyzing}
                    pendingLabel="Analyzing…"
                  />
                </Button>
              ) : undefined
            }
          />
          {!dirty ? (
            <Button
              className="ui-button"
              disabled={!canManage || actionsDisabled}
              onClick={onInfer}
              type="button"
            >
              <ActionButtonLabel
                idle="Analyze again"
                pending={isAnalyzing}
                pendingLabel="Analyzing…"
              />
            </Button>
          ) : null}
          {onCancel ? (
            <Button
              className="ui-button"
              disabled={actionsDisabled}
              onClick={onCancel}
              type="button"
            >
              Cancel
            </Button>
          ) : null}
          <Button
            className={saveEmphasis === "primary" ? "ui-button-primary" : "ui-button"}
            disabled={!canManage || actionsDisabled}
            onClick={onSave}
            type="button"
          >
            <ActionButtonLabel idle={saveLabel} pending={isSaving} pendingLabel="Saving…" />
          </Button>
        </div>
      </div>

      <fieldset className="min-w-0" disabled={!canManage || actionsDisabled}>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <CommandField
            label="Package manager"
            onChange={(value) => update("packageManager", value)}
            placeholder="pnpm"
            value={profile.packageManager}
          />
          <CommandField
            label="Install command"
            onChange={(value) => update("installCommand", value)}
            placeholder="pnpm install"
            value={profile.installCommand}
          />
          <CommandField
            label="Build command"
            onChange={(value) => update("buildCommand", value)}
            placeholder="pnpm build"
            value={profile.buildCommand}
          />
          <CommandField
            label="Test command"
            onChange={(value) => update("testCommand", value)}
            placeholder="pnpm test"
            value={profile.testCommand}
          />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <ListField
            className="min-h-24"
            label="Language hints"
            onChange={(value) => update("languageHints", value)}
            value={profile.languageHints}
          />
          <ListField
            className="min-h-24"
            label="Framework hints"
            onChange={(value) => update("frameworkHints", value)}
            value={profile.frameworkHints}
          />
          <ListField
            className="min-h-28 font-mono text-xs"
            hint={`Names only, for reference, up to ${MAX_ENV_KEY_SUGGESTIONS}. Save values in Workspace secrets to pass them to runs.`}
            label="Env key suggestions"
            onChange={(value) => update("envKeySuggestions", value)}
            value={profile.envKeySuggestions}
          />
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">Setup notes</span>
            <textarea
              className="ui-textarea min-h-28 w-full"
              onChange={(event) => update("setupNotes", event.target.value)}
              value={profile.setupNotes}
            />
          </label>
        </div>
      </fieldset>

      <div className="mt-4">
        <p className="text-xs font-medium text-muted">Source files</p>
        {profile.inferenceSources.length === 0 ? (
          <p className="mt-1 text-xs leading-5 text-muted">
            No source files matched.{" "}
            {canManage ? "Enter the commands you use for this repository." : null}
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-border rounded-content border border-border bg-control-muted px-3 font-mono text-xs text-foreground">
            {profile.inferenceSources.map((source) => (
              <li className="break-all py-1.5" key={source.path}>
                {source.path}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
