"use client";

import Link from "next/link";

import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useBlockPersonalSettings } from "@/features/settings/personal-settings-navigation";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import { workspaceActionError } from "@/features/settings/workspace-action-error";
import {
  factorySettingsResponseSchema,
  type FactorySettingsCommand,
  type FactorySettingsPatch,
  type FactorySettingsSnapshot,
} from "@/lib/factory-definitions/settings-contracts";
import { workspaceFactoryDefinitionPath } from "@/lib/routes";

type Phase = "loading" | "legacy" | "ready" | "error";
const formSections = ["agent", "executionPolicy", "deliveryPolicy"] as const;
type FormSection = (typeof formSections)[number];

type DirtySection = {
  displayed: FactorySettingsSnapshot;
  saveAgainst: FactorySettingsSnapshot;
};

type DirtySections = Readonly<Partial<Record<FormSection, DirtySection>>>;

type FactorySettings = {
  phase: Phase;
  snapshot: FactorySettingsSnapshot | null;
  canManage: boolean;
  busy: boolean;
  conflict: string | null;
  error: string | null;
  dirtySections: DirtySections;
  setDirty: (section: FormSection, displayed: FactorySettingsSnapshot | null) => void;
  reload: () => Promise<boolean>;
  save: (
    baseline: FactorySettingsSnapshot,
    patch: FactorySettingsPatch,
  ) => Promise<FactorySettingsSnapshot>;
};

const FactorySettingsContext = createContext<FactorySettings | null>(null);

export function useFactorySettings() {
  return useContext(FactorySettingsContext);
}

async function readFactorySettings(response: Response, fallback: string) {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(workspaceActionError(response.status, body) ?? fallback);
  }
  const parsed = factorySettingsResponseSchema.safeParse(body);
  if (!parsed.success) throw new Error(fallback);
  return parsed.data.snapshot;
}

export function FactorySettingsProvider({
  canManage,
  children,
  workspaceId,
}: {
  canManage: boolean;
  children: ReactNode;
  workspaceId: string;
}) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [snapshot, setSnapshot] = useState<FactorySettingsSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirtySections, setDirtySections] = useState<DirtySections>({});
  const inFlight = useRef(false);
  const url = `/api/workspaces/${workspaceId}/factory-definition/settings`;
  const hasDirtySections = Object.keys(dirtySections).length > 0;
  useBlockPersonalSettings(hasDirtySections, busy);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const fallback = "Couldn’t load factory configuration. Reload to try again.";
      try {
        const response = await fetch(url, { cache: "no-store", signal }).catch(() => {
          throw new Error(fallback);
        });
        const next = await readFactorySettings(response, fallback);
        if (signal?.aborted) return false;
        setSnapshot(next);
        setPhase(next ? "ready" : "legacy");
        setConflict(null);
        setError(null);
        return true;
      } catch (caught) {
        if (signal?.aborted) return false;
        setPhase((current) => (current === "ready" ? current : "error"));
        setError(caught instanceof Error ? caught.message : fallback);
        return false;
      }
    },
    [url],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const setDirty = useCallback(
    (section: FormSection, displayed: FactorySettingsSnapshot | null) => {
      setDirtySections((current) => {
        if (Boolean(current[section]) === Boolean(displayed)) return current;
        const next = { ...current };
        if (displayed) next[section] = { displayed, saveAgainst: displayed };
        else delete next[section];
        return next;
      });
    },
    [],
  );

  async function reload() {
    if (inFlight.current || phase === "loading") return false;
    inFlight.current = true;
    setBusy(true);
    try {
      return await load();
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  async function save(baseline: FactorySettingsSnapshot, patch: FactorySettingsPatch) {
    if (!canManage || phase !== "ready" || inFlight.current) {
      throw new Error("Factory settings are busy. Try again.");
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const fallback =
      "Couldn’t confirm the draft was saved. Reload configuration before trying again.";
    const body = {
      action: "save",
      expectedActivationNumber: baseline.activationNumber,
      expectedDraftId: baseline.draft?.id ?? null,
      patch,
    } satisfies FactorySettingsCommand;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => {
        throw new Error(fallback);
      });
      if (response.status === 409) {
        const message = "Factory settings changed. Reload to review the latest draft.";
        setConflict(message);
        throw new Error(message);
      }
      const next = await readFactorySettings(response, fallback);
      if (!next) throw new Error(fallback);
      setSnapshot(next);
      setDirtySections((current) => advanceUnchangedSections(current, baseline, next));
      setConflict(null);
      return next;
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <FactorySettingsContext.Provider
      value={{
        phase,
        snapshot,
        canManage,
        busy,
        conflict,
        error,
        dirtySections,
        setDirty,
        reload,
        save,
      }}
    >
      {children}
    </FactorySettingsContext.Provider>
  );
}

type DefaultFactoryScope = { defaultFactoryId?: string; workspaceSlug: string };

export function FactorySettingsHandoff({ children, href }: { children: ReactNode; href?: string }) {
  const settings = useFactorySettings();
  if (!settings?.canManage) return null;
  if (
    settings.busy ||
    Object.keys(settings.dirtySections).length ||
    settings.conflict ||
    settings.error
  ) {
    return (
      <p className="type-secondary text-muted" role="status">
        {settings.busy ? (
          "Wait for your changes to finish before opening Factory."
        ) : Object.keys(settings.dirtySections).length ? (
          "Save or discard your unsaved edits before opening Factory."
        ) : (
          <>
            Reload configuration in{" "}
            <a className="underline" href="#factory-configuration">
              Default factory settings
            </a>{" "}
            before opening Factory.
          </>
        )}
      </p>
    );
  }
  if (!href) {
    return (
      <p className="type-secondary text-muted" role="status">
        The default factory is unavailable. Refresh Settings to try again.
      </p>
    );
  }
  return (
    <Link className="ui-button" href={href} prefetch={false}>
      {children}
    </Link>
  );
}

export function FactoryDraftReviewHandoff({
  defaultFactoryId,
  workspaceSlug,
}: DefaultFactoryScope) {
  const settings = useFactorySettings();
  const snapshot = settings?.snapshot;
  if (!settings?.canManage || !snapshot?.draft) return null;
  const href = defaultFactoryId
    ? `${workspaceFactoryDefinitionPath(workspaceSlug, {
        factory: defaultFactoryId,
        draft: snapshot.draft.id,
        reviewActivation: snapshot.activationNumber,
      })}#candidate-tests`
    : undefined;
  return <FactorySettingsHandoff href={href}>Review and test saved draft</FactorySettingsHandoff>;
}

export function FactorySettingsPanel({ defaultFactoryId, workspaceSlug }: DefaultFactoryScope) {
  const settings = useFactorySettings();
  if (!settings || (settings.phase === "legacy" && !settings.canManage)) return null;

  const { phase, snapshot, canManage, busy, conflict, error, dirtySections, reload } = settings;
  const message = conflict ?? error;
  const draft = snapshot?.draft;
  const published = snapshot?.published;
  return (
    <>
      {phase === "loading" ? (
        <p className="text-[13px] text-muted" role="status">
          Loading factory configuration…
        </p>
      ) : (
        <div className="space-y-3 rounded-[6px] border border-border bg-sheet p-4">
          {snapshot ? (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]" role="status">
              <p>
                <span className="font-semibold">Published</span>{" "}
                {published ? `#${snapshot.activationNumber}` : "No version published"}
              </p>
              {canManage ? (
                <p>
                  <span className="font-semibold">Draft</span> {draft ? "Saved" : "No saved draft"}
                </p>
              ) : null}
              {Object.keys(dirtySections).length ? (
                <p className="text-warning">Unsaved edits</p>
              ) : null}
            </div>
          ) : null}
          <InlineActionMessage message={message ? { kind: "error", text: message } : null} />
          <div className="flex flex-wrap gap-3">
            {phase !== "legacy" ? (
              <button
                className="ui-button"
                disabled={busy}
                onClick={() => void reload()}
                type="button"
              >
                Reload configuration
              </button>
            ) : null}
            {canManage &&
              (draft ? (
                <FactoryDraftReviewHandoff
                  defaultFactoryId={defaultFactoryId}
                  workspaceSlug={workspaceSlug}
                />
              ) : phase !== "error" ? (
                <FactorySettingsHandoff
                  href={
                    defaultFactoryId
                      ? workspaceFactoryDefinitionPath(workspaceSlug, { factory: defaultFactoryId })
                      : undefined
                  }
                >
                  Open Runtime &amp; Releases
                </FactorySettingsHandoff>
              ) : null)}
          </div>
          {published || (canManage && draft) ? (
            <details className="type-secondary text-muted">
              <summary className="w-fit cursor-pointer">Revision details</summary>
              {published ? (
                <p className="mt-2 [overflow-wrap:anywhere]">
                  Published digest: <code>{published.digest}</code>
                </p>
              ) : null}
              {canManage && draft ? (
                <p className="mt-1 [overflow-wrap:anywhere]">
                  Draft digest: <code>{draft.digest}</code>
                </p>
              ) : null}
            </details>
          ) : null}
        </div>
      )}
    </>
  );
}

export type FactorySettingsFormRevision = {
  snapshot: FactorySettingsSnapshot;
  busy: boolean;
  save: (patch: FactorySettingsPatch) => Promise<FactorySettingsSnapshot>;
  setDirty: (dirty: boolean) => void;
};

function factoryScopeKey(snapshot: FactorySettingsSnapshot) {
  return `${snapshot.repositoryId}:${snapshot.pipeline.id}:${snapshot.activationNumber}:${snapshot.published?.id ?? "unpublished"}`;
}

function revisionKey(snapshot: FactorySettingsSnapshot) {
  return `${factoryScopeKey(snapshot)}:${snapshot.draft?.id ?? ""}`;
}

function advanceUnchangedSections(
  dirtySections: DirtySections,
  submitted: FactorySettingsSnapshot,
  accepted: FactorySettingsSnapshot,
) {
  if (factoryScopeKey(submitted) !== factoryScopeKey(accepted)) return dirtySections;

  let updated: Partial<Record<FormSection, DirtySection>> | undefined;
  const submittedKey = revisionKey(submitted);
  for (const section of formSections) {
    const edit = dirtySections[section];
    if (!edit || revisionKey(edit.saveAgainst) !== submittedKey) continue;

    const displayedValue = JSON.stringify(edit.displayed[section]);
    if (
      displayedValue !== JSON.stringify(submitted[section]) ||
      displayedValue !== JSON.stringify(accepted[section])
    ) {
      continue;
    }

    // Keep the form mounted on its displayed snapshot while advancing its write version.
    updated ??= { ...dirtySections };
    updated[section] = { displayed: edit.displayed, saveAgainst: accepted };
  }
  return updated ?? dirtySections;
}

export function useFactorySettingsForm(section: FormSection) {
  const settings = useFactorySettings();
  const latest = settings?.snapshot;
  const reportDirty = settings?.setDirty;
  const edit = settings?.dirtySections[section];
  const displayed = edit?.displayed ?? latest;
  const saveAgainst = edit?.saveAgainst ?? latest;

  const setDirty = useCallback(
    (dirty: boolean) => {
      reportDirty?.(section, dirty ? (displayed ?? null) : null);
    },
    [displayed, reportDirty, section],
  );

  useEffect(() => () => reportDirty?.(section, null), [reportDirty, section]);

  const blocked = Boolean(settings && settings.phase !== "legacy" && !displayed);
  const stale = Boolean(edit && (!latest || revisionKey(latest) !== revisionKey(edit.saveAgainst)));
  const revision: FactorySettingsFormRevision | null =
    settings && displayed && saveAgainst
      ? {
          snapshot: displayed,
          busy: settings.busy,
          save: (patch) => settings.save(saveAgainst, patch),
          setDirty,
        }
      : null;
  return { blocked, revision, stale };
}

const sectionLabels: Record<FormSection, string> = {
  agent: "coding agent",
  executionPolicy: "execution policy",
  deliveryPolicy: "delivery policy",
};

export function FactorySettingsFormConflict({
  discard,
  section,
}: {
  discard: () => void;
  section: FormSection;
}) {
  const label = sectionLabels[section];
  return (
    <div
      className="my-3 flex flex-wrap items-center gap-3 rounded-[6px] border border-warning/20 bg-warning-soft px-3 py-2 text-[13px] text-warning"
      role="status"
    >
      <p>The {label} has unsaved edits from an earlier version.</p>
      <button className="ui-button" onClick={discard} type="button">
        Discard {label} edits
      </button>
    </div>
  );
}

export function FactorySettingsForm({
  children,
  section,
}: {
  children: (revision: FactorySettingsFormRevision | null) => ReactNode;
  section: FormSection;
}) {
  const { blocked, revision, stale } = useFactorySettingsForm(section);
  if (blocked) return null;
  if (!revision) return children(null);
  return (
    <>
      {stale ? (
        <FactorySettingsFormConflict discard={() => revision.setDirty(false)} section={section} />
      ) : null}
      <Fragment key={revisionKey(revision.snapshot)}>{children(revision)}</Fragment>
    </>
  );
}
