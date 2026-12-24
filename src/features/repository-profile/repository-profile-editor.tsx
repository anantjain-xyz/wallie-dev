"use client";

import { useState, type RefObject } from "react";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";

type EditableProfile = RepositoryProfileState;
type ProfileHintKind = "framework" | "language" | "package";

export function RepositorySwitchDialog({
  dirty,
  onConfirm,
  onOpenChange,
  open,
  restoreFocusRef,
}: {
  dirty: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  restoreFocusRef: RefObject<HTMLElement | null>;
}) {
  return (
    <DestructiveConfirmationDialog
      actionLabel="Change repository"
      cancelLabel={dirty ? "Keep editing" : "Keep repository"}
      description={
        <>
          Changing repositories clears progress for repository setup, agent settings, and
          verification. Saved settings aren’t deleted.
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

function ProfileField({
  label,
  onChange,
  placeholder,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  placeholder?: string;
  value: string;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-muted">{label}</span>
      <input
        className="ui-input w-full"
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        value={value}
      />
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
  onChange: (profile: EditableProfile, dirty?: boolean) => void;
  onInfer: () => void;
  onSave: () => void;
  profile: EditableProfile;
  /** Secondary while another action on the page is the next step. */
  saveEmphasis?: "primary" | "secondary";
  saveLabel?: string;
}) {
  const actionsDisabled = isAnalyzing || isSaving;
  const [confirmAnalyze, setConfirmAnalyze] = useState(false);

  function update<K extends keyof EditableProfile>(key: K, value: EditableProfile[K]) {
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
          <ProfileField
            label="Package manager"
            onChange={(value) => update("packageManager", value.trim() || null)}
            placeholder="pnpm"
            value={profile.packageManager ?? ""}
          />
          <ProfileField
            label="Install command"
            onChange={(value) => update("installCommand", value.trim() || null)}
            placeholder="pnpm install"
            value={profile.installCommand ?? ""}
          />
          <ProfileField
            label="Build command"
            onChange={(value) => update("buildCommand", value.trim() || null)}
            placeholder="pnpm build"
            value={profile.buildCommand ?? ""}
          />
          <ProfileField
            label="Test command"
            onChange={(value) => update("testCommand", value.trim() || null)}
            placeholder="pnpm test"
            value={profile.testCommand ?? ""}
          />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">Language hints</span>
            <textarea
              className="ui-textarea min-h-24 w-full"
              onChange={(event) => update("languageHints", splitList(event.target.value))}
              value={joinList(profile.languageHints)}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">Framework hints</span>
            <textarea
              className="ui-textarea min-h-24 w-full"
              onChange={(event) => update("frameworkHints", splitList(event.target.value))}
              value={joinList(profile.frameworkHints)}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">Env key suggestions</span>
            <textarea
              className="ui-textarea min-h-28 w-full font-mono text-xs"
              onChange={(event) => update("envKeySuggestions", splitList(event.target.value))}
              value={joinList(profile.envKeySuggestions)}
            />
            <span className="block text-xs text-muted">
              Names only, for reference. Save values in Workspace secrets to pass them to runs.
            </span>
          </label>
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
