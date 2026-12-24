"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import {
  useProviderModelCatalog,
  type ProviderModelCatalogState,
} from "@/features/settings/model-catalog-picker";
import { cn } from "@/lib/utils";

import {
  botModelApiPath,
  botModelDefaultLabel,
  botModelErrorCopy,
  botModelErrorFromResponse,
  type BotModelErrorCode,
  type BotModelPayload,
  type BotModelSaved,
} from "./bot-model-contracts";
import { BotModelPicker, botModelDetailsOf, botModelWarning } from "./bot-model-picker";

export type BotModelLoad =
  | { phase: "loading" }
  | { phase: "failed"; error: BotModelErrorCode }
  | { phase: "ready"; saved: BotModelPayload };

/** The picker while it is open: the model picked so far (null: the default). */
export type BotModelChoosing = { draft: string | null } | null;

/**
 * The Model section of a bot's settings dialog (docs/architecture/bots.md,
 * "Model"). Reads the owner's choice each time the dialog opens and changes it
 * through `set_bot_model`, guarded by the revision it read. The OpenRouter
 * catalog is fetched only once it is needed: to describe a chosen model, or to
 * pick one.
 */
export function BotModelSection({
  archived,
  botId,
  botName,
  className,
}: {
  archived: boolean;
  botId: string;
  botName: string;
  className?: string;
}) {
  const [loaded, setLoaded] = useState<BotModelLoad>({ phase: "loading" });
  const [choosing, setChoosing] = useState<BotModelChoosing>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<BotModelErrorCode | null>(null);
  const loadRef = useRef<AbortController | null>(null);
  const { announce } = useOptionalLiveRegion();
  const catalog = useProviderModelCatalog(
    choosing !== null ||
      (loaded.phase === "ready" &&
        (loaded.saved.model !== null || (loaded.saved.workspaceDefault ?? null) !== null)),
  );

  async function load() {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    setLoaded((current) => (current.phase === "ready" ? current : { phase: "loading" }));
    try {
      const response = await fetch(botModelApiPath(botId), {
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setLoaded({ phase: "failed", error: botModelErrorFromResponse(response.status, body) });
        return;
      }
      setLoaded({ phase: "ready", saved: body as BotModelPayload });
    } catch {
      if (!controller.signal.aborted) setLoaded({ phase: "failed", error: "network" });
    }
  }

  const loadOnMount = useRef(load);
  useEffect(() => {
    loadOnMount.current = load;
  });
  useEffect(() => {
    void loadOnMount.current();
    return () => loadRef.current?.abort();
  }, []);

  async function save() {
    if (saving || loaded.phase !== "ready" || choosing === null) return;
    const before = loaded.saved;
    setSaving(true);
    setSaveError(null);
    try {
      const response = await fetch(botModelApiPath(botId), {
        body: JSON.stringify({ model: choosing.draft, expectedRevision: before.revision }),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = botModelErrorFromResponse(response.status, body);
        setSaveError(error);
        announce(botModelErrorCopy(error));
        // Another tab changed it: show what is stored now.
        if (error === "stale") {
          setChoosing(null);
          void load();
        }
        return;
      }
      const saved = body as BotModelSaved;
      const next = { ...saved, workspaceDefault: before.workspaceDefault ?? null };
      setLoaded({ phase: "ready", saved: next });
      setChoosing(null);
      announce(
        `Model saved. ${botName} answers with ${saved.model ?? botModelDefaultLabel(next.workspaceDefault)} from your next message.`,
      );
    } catch {
      setSaveError("network");
      announce(botModelErrorCopy("network"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <BotModelPanel
      archived={archived}
      botName={botName}
      catalog={catalog}
      choosing={choosing}
      className={className}
      loaded={loaded}
      onCancel={() => {
        setChoosing(null);
        setSaveError(null);
      }}
      onPick={(draft) => {
        setChoosing({ draft });
        setSaveError(null);
      }}
      onReload={() => void load()}
      onSave={() => void save()}
      onStart={() => {
        if (loaded.phase !== "ready") return;
        setChoosing({ draft: loaded.saved.model });
        setSaveError(null);
      }}
      saveError={saveError}
      saving={saving}
    />
  );
}

/**
 * The Model section as the dialog shows it. Pure: `BotModelSection` owns the
 * requests; the `/dev/bots` fixtures render this directly.
 */
export function BotModelPanel({
  archived,
  botName,
  catalog,
  choosing,
  className,
  loaded,
  onCancel,
  onPick,
  onReload,
  onSave,
  onStart,
  saveError,
  saving,
}: {
  archived: boolean;
  botName: string;
  catalog: ProviderModelCatalogState;
  choosing: BotModelChoosing;
  className?: string;
  loaded: BotModelLoad;
  onCancel: () => void;
  /** A model id, or null for the default. */
  onPick: (model: string | null) => void;
  onReload: () => void;
  onSave: () => void;
  /** Opens the picker on the saved model. */
  onStart: () => void;
  saveError: BotModelErrorCode | null;
  saving: boolean;
}) {
  const headingId = useId();
  const saved = loaded.phase === "ready" ? loaded.saved.model : null;
  // Absent from a server that predates the workspace default.
  const workspaceDefault =
    loaded.phase === "ready" ? (loaded.saved.workspaceDefault ?? null) : null;
  const defaultLabel = botModelDefaultLabel(workspaceDefault);
  const defaultDetails =
    workspaceDefault === null
      ? "The model this Wallie deployment runs bots on. It can change when Wallie updates it."
      : "The model this workspace’s owners and admins chose for bots without their own. It changes when they change it.";
  // A bot on the default can fail when the workspace's choice no longer works.
  const warning = botModelWarning(catalog, saved ?? workspaceDefault);
  const savedDetails = botModelDetailsOf(catalog, saved);
  const workspaceDefaultDetails = botModelDetailsOf(catalog, workspaceDefault);

  return (
    <section
      aria-labelledby={headingId}
      className={cn("space-y-3", className)}
      data-bot-model-section=""
    >
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground" id={headingId}>
          Model
        </h3>
        <p className="text-sm leading-6 text-muted">
          The model {botName} answers with. The workspace’s OpenRouter key pays for it, and every
          reply counts toward your spend limits.
        </p>
      </div>
      {loaded.phase === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading…
        </p>
      ) : loaded.phase === "failed" ? (
        <div className="space-y-3">
          <p className="text-sm text-foreground" role="alert">
            Couldn’t load the model. {botModelErrorCopy(loaded.error)}
          </p>
          <Button className="ui-button min-h-9 text-sm" onClick={onReload} type="button">
            Try again
          </Button>
        </div>
      ) : choosing === null ? (
        <div className="space-y-2">
          <div
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-content border border-border px-3 py-2.5"
            data-bot-model-current={saved ?? ""}
          >
            <div className="grid min-w-0 flex-1 basis-56 gap-0.5">
              {saved === null && workspaceDefault !== null ? (
                <>
                  <span className="text-sm font-medium wrap-anywhere text-foreground">
                    {defaultLabel}
                  </span>
                  <span className="text-xs wrap-anywhere text-muted">
                    {workspaceDefaultDetails ? `${workspaceDefaultDetails}. ` : ""}The model this
                    workspace chose for bots without their own.
                  </span>
                </>
              ) : saved === null ? (
                <>
                  <span className="text-sm font-medium text-foreground">{defaultLabel}</span>
                  <span className="text-xs text-muted">
                    The model this Wallie deployment runs bots on. Usage below names the model of
                    the newest answer.
                  </span>
                </>
              ) : (
                <>
                  <span className="font-mono text-xs wrap-anywhere text-foreground">{saved}</span>
                  {savedDetails ? (
                    <span className="text-xs wrap-anywhere text-muted">{savedDetails}</span>
                  ) : null}
                </>
              )}
            </div>
            {archived ? null : (
              <Button
                className="ui-button min-h-9 shrink-0 text-sm"
                onClick={onStart}
                type="button"
              >
                Change model
              </Button>
            )}
          </div>
          {warning ? (
            <p className="text-xs text-warning" role="status">
              {warning}
            </p>
          ) : null}
          {archived ? (
            <p className="text-sm text-muted">{botName} is archived, so its model can’t change.</p>
          ) : null}
          {saveError ? (
            <p className="text-sm text-danger" role="alert">
              {botModelErrorCopy(saveError)}
            </p>
          ) : null}
        </div>
      ) : (
        <BotModelPicker
          catalog={catalog}
          defaultDetails={defaultDetails}
          defaultLabel={defaultLabel}
          draft={choosing.draft}
          error={saveError ? botModelErrorCopy(saveError) : null}
          footnote={`${botName} uses the model from your next message. Prices are OpenRouter’s list prices per million tokens; a larger model costs more per reply.`}
          onCancel={onCancel}
          onPick={onPick}
          onSave={onSave}
          saved={saved}
          saving={saving}
        />
      )}
    </section>
  );
}
