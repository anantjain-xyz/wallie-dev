"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import {
  useProviderModelCatalog,
  type ProviderModelCatalogState,
} from "@/features/settings/model-catalog-picker";
import {
  formatContextLength,
  formatModelPrice,
  type ProviderModelCatalogEntry,
} from "@/lib/agent-config/provider-model-catalog";
import { cn } from "@/lib/utils";

import {
  botModelApiPath,
  botModelCatalogId,
  botModelErrorCopy,
  botModelErrorFromResponse,
  botModelOfCatalogId,
  type BotModelErrorCode,
  type BotModelPayload,
  type BotModelSaved,
} from "./bot-model-contracts";

export type BotModelLoad =
  | { phase: "loading" }
  | { phase: "failed"; error: BotModelErrorCode }
  | { phase: "ready"; saved: BotModelPayload };

/** The picker while it is open: the model picked so far (null: the default). */
export type BotModelChoosing = { draft: string | null } | null;

const RESULT_LIMIT = 50;
const DEFAULT_LABEL = "Wallie’s default";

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
    choosing !== null || (loaded.phase === "ready" && loaded.saved.model !== null),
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
      setLoaded({ phase: "ready", saved });
      setChoosing(null);
      announce(
        `Model saved. ${botName} answers with ${saved.model ?? DEFAULT_LABEL} from your next message.`,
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

function modelDetails(entry: ProviderModelCatalogEntry | undefined) {
  if (!entry) return null;
  return [entry.name, formatModelPrice(entry), formatContextLength(entry.contextLength)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Why replies on the saved model may fail, from the catalog; null when it is
 * fine or the catalog cannot tell (not loaded, or empty before a first refresh).
 */
export function botModelWarning(catalog: ProviderModelCatalogState, model: string | null) {
  if (model === null || catalog.status !== "ready") return null;
  if (!catalog.models.some(({ delisted }) => !delisted)) return null;
  const entry = catalog.models.find(({ id }) => id === botModelCatalogId(model));
  if (!entry || entry.delisted)
    return `OpenRouter no longer lists ${model}. Replies may fail until you choose another model.`;
  if (!entry.toolCalling)
    return `${model} no longer supports tool calling on OpenRouter. Replies may fail until you choose another model.`;
  return null;
}

function Choice({
  details,
  disabled,
  label,
  mono,
  onChoose,
  selected,
}: {
  details: string | null;
  disabled: boolean;
  label: string;
  mono: boolean;
  onChoose: () => void;
  selected: boolean;
}) {
  return (
    <li>
      <button
        aria-pressed={selected}
        className={cn(
          "grid w-full min-w-0 gap-0.5 rounded-content border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring) disabled:opacity-60",
          selected
            ? "border-accent bg-accent-soft"
            : "border-border bg-sheet hover:border-border-strong",
        )}
        disabled={disabled}
        onClick={onChoose}
        type="button"
      >
        <span
          className={cn(
            "wrap-anywhere text-foreground",
            mono ? "font-mono text-xs" : "text-sm font-medium",
          )}
        >
          {label}
        </span>
        {details ? <span className="text-xs wrap-anywhere text-muted">{details}</span> : null}
      </button>
    </li>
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
  const searchId = useId();
  const [query, setQuery] = useState("");
  const byId = useMemo(
    () => new Map(catalog.status === "ready" ? catalog.models.map((m) => [m.id, m]) : []),
    [catalog],
  );
  // What set_bot_model accepts: listed models that call tools.
  const pickable = useMemo(
    () =>
      catalog.status === "ready"
        ? catalog.models.flatMap((entry) => {
            const model = botModelOfCatalogId(entry.id);
            return model && entry.toolCalling && !entry.delisted ? [{ entry, model }] : [];
          })
        : [],
    [catalog],
  );
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = terms.length
    ? pickable.filter(({ entry, model }) => {
        const text = `${model} ${entry.name ?? ""}`.toLowerCase();
        return terms.every((term) => text.includes(term));
      })
    : pickable;
  const shown = found.slice(0, RESULT_LIMIT);
  const saved = loaded.phase === "ready" ? loaded.saved.model : null;
  const warning = botModelWarning(catalog, saved);
  const savedDetails = saved === null ? null : modelDetails(byId.get(botModelCatalogId(saved)));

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
          <button className="ui-button min-h-9 text-sm" onClick={onReload} type="button">
            Try again
          </button>
        </div>
      ) : choosing === null ? (
        <div className="space-y-2">
          <div
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-content border border-border px-3 py-2.5"
            data-bot-model-current={saved ?? ""}
          >
            <div className="grid min-w-0 flex-1 basis-56 gap-0.5">
              {saved === null ? (
                <>
                  <span className="text-sm font-medium text-foreground">{DEFAULT_LABEL}</span>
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
              <button
                className="ui-button min-h-9 shrink-0 text-sm"
                onClick={onStart}
                type="button"
              >
                Change model
              </button>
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
        <div className="grid min-w-0 gap-3" data-bot-model-picker="">
          <ul className="grid gap-1.5">
            <Choice
              details="The model this Wallie deployment runs bots on. It can change when Wallie updates it."
              disabled={saving}
              label={DEFAULT_LABEL}
              mono={false}
              onChoose={() => onPick(null)}
              selected={choosing.draft === null}
            />
          </ul>
          <div className="grid gap-1.5">
            <label className="type-label" htmlFor={searchId}>
              OpenRouter models that support tool calling
            </label>
            {catalog.status === "loading" ? (
              <p className="text-xs text-muted" role="status">
                Loading OpenRouter’s model list…
              </p>
            ) : pickable.length === 0 ? (
              <p className="text-xs text-muted" role="status">
                OpenRouter’s model list isn’t available right now. Try again later.
              </p>
            ) : (
              <>
                <input
                  autoComplete="off"
                  className="ui-input w-full"
                  disabled={saving}
                  id={searchId}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder="Search by id or name"
                  spellCheck={false}
                  type="search"
                  value={query}
                />
                <p className="text-xs text-muted" role="status">
                  {found.length === 0
                    ? "No models match."
                    : found.length > shown.length
                      ? `Showing ${shown.length} of ${found.length} models. Refine the search to see more.`
                      : `${found.length} ${found.length === 1 ? "model" : "models"}.`}
                </p>
                <ul
                  aria-label="OpenRouter models"
                  className="grid max-h-72 gap-1.5 overflow-y-auto pr-1"
                >
                  {shown.map(({ entry, model }) => (
                    <Choice
                      details={modelDetails(entry)}
                      disabled={saving}
                      key={model}
                      label={model}
                      mono
                      onChoose={() => onPick(model)}
                      selected={choosing.draft === model}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
          <p className="text-xs text-muted">
            {botName} uses the model from your next message. Prices are OpenRouter’s list prices per
            million tokens; a larger model costs more per reply.
          </p>
          {saveError ? (
            <p className="text-sm text-danger" role="alert">
              {botModelErrorCopy(saveError)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {/* The pick may be scrolled out of the list, or past its first results. */}
            <p
              className="min-w-0 flex-1 basis-full text-xs text-muted sm:basis-48"
              data-bot-model-draft=""
            >
              Selected:{" "}
              {choosing.draft === null ? (
                <span className="font-medium text-foreground">{DEFAULT_LABEL}</span>
              ) : (
                <span className="font-mono wrap-anywhere text-foreground">{choosing.draft}</span>
              )}
            </p>
            <button
              className="ui-button min-h-9 text-sm"
              disabled={saving}
              onClick={onCancel}
              type="button"
            >
              Cancel
            </button>
            <button
              className="ui-button-primary min-h-9 text-sm"
              disabled={saving || choosing.draft === saved}
              onClick={onSave}
              type="button"
            >
              <ActionButtonLabel idle="Save model" pending={saving} pendingLabel="Saving…" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
