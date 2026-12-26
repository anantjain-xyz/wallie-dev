"use client";

import { useEffect, useId, useMemo, useState } from "react";

import { getRecommendedAgentModel, type AgentProvider } from "@/lib/agent-config/contracts";
import { agentModelCatalogEntries } from "@/lib/agent-config/model-catalog";
import {
  formatContextLength,
  formatModelPrice,
  providerModelCatalogResponseSchema,
  type ProviderModelCatalogEntry,
} from "@/lib/agent-config/provider-model-catalog";
import { cn } from "@/lib/utils";

const resultLimit = 50;
const catalogProviders: ReadonlySet<AgentProvider> = new Set(["opencode", "pi"]);

export type ProviderModelCatalogState =
  | { status: "loading" }
  | { status: "ready"; models: ProviderModelCatalogEntry[] }
  | { status: "unavailable" };

let catalogRequest: Promise<ProviderModelCatalogEntry[]> | null = null;

/** Load the global OpenRouter catalog once per page. */
function loadProviderModelCatalog(): Promise<ProviderModelCatalogEntry[]> {
  catalogRequest ??= fetch("/api/model-catalog", { credentials: "same-origin" })
    .then(async (response) => {
      if (!response.ok) throw new Error("The model catalog is unavailable.");
      return providerModelCatalogResponseSchema.parse(await response.json()).models;
    })
    .catch((error: unknown) => {
      catalogRequest = null;
      throw error;
    });
  return catalogRequest;
}

/** Serve this catalog instead of fetching it. For `src/app/dev` fixtures only. */
export function primeProviderModelCatalogFixture(models: ProviderModelCatalogEntry[]) {
  catalogRequest = Promise.resolve(models);
}

/** The global OpenRouter catalog, fetched once per page when `enabled`. */
export function useProviderModelCatalog(enabled: boolean): ProviderModelCatalogState {
  const [state, setState] = useState<ProviderModelCatalogState>({ status: "loading" });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadProviderModelCatalog()
      .then((models) => {
        if (active) setState({ status: "ready", models });
      })
      .catch(() => {
        if (active) setState({ status: "unavailable" });
      });
    return () => {
      active = false;
    };
  }, [enabled]);
  return state;
}

/** Whether the provider's model ids can come from the OpenRouter catalog. */
export function usesOpenRouterCatalog(provider: AgentProvider) {
  return catalogProviders.has(provider);
}

function matches(entry: ProviderModelCatalogEntry, terms: string[]) {
  const text = `${entry.id} ${entry.name ?? ""}`.toLowerCase();
  return terms.every((term) => text.includes(term));
}

/** A soft warning when an OpenRouter model id is missing from, or dropped by, the catalog. */
function catalogWarning(catalog: ProviderModelCatalogState, model: string) {
  if (catalog.status !== "ready" || !model.startsWith("openrouter/")) return null;
  if (!catalog.models.some(({ delisted }) => !delisted)) return null;
  const entry = catalog.models.find(({ id }) => id === model);
  if (!entry)
    return `${model} is not in OpenRouter's model list. Check the id; Wallie still saves it.`;
  if (entry.delisted) {
    return `OpenRouter no longer lists ${model}. Runs may fail until you choose another model.`;
  }
  return null;
}

/** The catalog's soft warning for a saved or typed model, on its own. */
export function ModelCatalogWarning({
  provider,
  value,
}: {
  provider: AgentProvider;
  value: string;
}) {
  const enabled = usesOpenRouterCatalog(provider);
  const catalog = useProviderModelCatalog(enabled);
  const warning = enabled ? catalogWarning(catalog, value.trim()) : null;
  return warning ? (
    <p className="text-xs text-warning" role="status">
      {warning}
    </p>
  ) : null;
}

function ModelChoice({
  entry,
  label,
  selected,
  disabled,
  choose,
}: {
  entry?: ProviderModelCatalogEntry;
  label: string;
  selected: boolean;
  disabled?: boolean;
  choose: () => void;
}) {
  const details = entry
    ? [entry.name, formatModelPrice(entry), formatContextLength(entry.contextLength)].filter(
        Boolean,
      )
    : [];
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        disabled={disabled}
        onClick={choose}
        className={cn(
          "grid w-full min-w-0 gap-0.5 rounded-content border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring) disabled:opacity-60",
          selected
            ? "border-accent bg-accent-soft forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]"
            : "border-border bg-sheet hover:border-border-strong",
        )}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-xs wrap-anywhere text-foreground">{label}</span>
          {entry?.foremanCapable ? (
            <span className="type-annotation rounded-full border border-accent/30 px-1.5 font-medium text-accent">
              Foreman-capable
            </span>
          ) : null}
        </span>
        {details.length ? (
          <span className="text-xs text-muted wrap-anywhere">{details.join(" · ")}</span>
        ) : null}
      </button>
    </li>
  );
}

/**
 * Curated models first, then a searchable list of every model in OpenRouter's
 * catalog, for the OpenCode and Pi providers. Choosing writes the exact id
 * through `onChange`; saving still validates syntax only, so a model missing
 * from the catalog gets a soft warning, never an error.
 */
export function ModelCatalogPicker({
  provider,
  value,
  onChange,
  disabled = false,
  showCurated = true,
  showWarning = true,
  pinNote = "Choosing a model saves it explicitly, so this workspace stops following Wallie's recommended-model updates.",
}: {
  provider: AgentProvider;
  value: string;
  onChange: (model: string) => void;
  disabled?: boolean;
  /** Show the Recommended and Reviewed alternatives groups. */
  showCurated?: boolean;
  /** Show the soft not-in-catalog warning; turn off when `ModelCatalogWarning` renders it. */
  showWarning?: boolean;
  pinNote?: string;
}) {
  const enabled = usesOpenRouterCatalog(provider);
  const catalog = useProviderModelCatalog(enabled);
  const [query, setQuery] = useState("");
  const searchId = useId();
  const models = useMemo(
    () => (catalog.status === "ready" ? catalog.models.filter(({ delisted }) => !delisted) : []),
    [catalog],
  );
  const byId = useMemo(
    () => new Map(catalog.status === "ready" ? catalog.models.map((m) => [m.id, m]) : []),
    [catalog],
  );
  if (!enabled) return null;

  const selected = value.trim();
  const recommended = getRecommendedAgentModel(provider);
  const curated = agentModelCatalogEntries(provider);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = terms.length ? models.filter((entry) => matches(entry, terms)) : models;
  const shown = found.slice(0, resultLimit);
  const warning = showWarning ? catalogWarning(catalog, selected) : null;

  return (
    <div className="grid min-w-0 gap-3">
      {showCurated ? (
        <>
          <div className="grid gap-1.5">
            <p className="type-label">Recommended</p>
            <ul className="grid gap-1.5">
              <ModelChoice
                label={`${recommended} (follows Wallie's recommendation)`}
                entry={byId.get(recommended)}
                selected={selected === recommended}
                disabled={disabled}
                choose={() => onChange(recommended)}
              />
            </ul>
          </div>
          {curated.length > 1 ? (
            <div className="grid gap-1.5">
              <p className="type-label">Reviewed alternatives</p>
              <ul className="grid gap-1.5">
                {curated.slice(1).map(({ id, label }) => (
                  <ModelChoice
                    key={id}
                    label={`${label} · ${id}`}
                    entry={byId.get(id)}
                    selected={selected === id}
                    disabled={disabled}
                    choose={() => onChange(id)}
                  />
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
      <div className="grid gap-1.5">
        <label className="type-label" htmlFor={searchId}>
          All OpenRouter models
        </label>
        <p className="text-xs text-muted">{pinNote}</p>
        {catalog.status === "loading" ? (
          <p className="text-xs text-muted" role="status">
            Loading OpenRouter&apos;s model list…
          </p>
        ) : catalog.status === "unavailable" || models.length === 0 ? (
          <p className="text-xs text-muted" role="status">
            OpenRouter&apos;s model list is not available yet. You can still type a model id.
          </p>
        ) : (
          <>
            <input
              id={searchId}
              type="search"
              autoComplete="off"
              spellCheck={false}
              className="ui-input w-full"
              placeholder="Search by id or name"
              disabled={disabled}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <p className="text-xs text-muted" role="status">
              {found.length === 0
                ? "No OpenRouter models match."
                : found.length > shown.length
                  ? `Showing ${shown.length} of ${found.length} models. Refine the search to see more.`
                  : `${found.length} ${found.length === 1 ? "model" : "models"}.`}
            </p>
            <ul
              className="grid max-h-80 gap-1.5 overflow-y-auto pr-1"
              aria-label="OpenRouter models"
            >
              {shown.map((entry) => (
                <ModelChoice
                  key={entry.id}
                  entry={entry}
                  label={entry.id}
                  selected={selected === entry.id}
                  disabled={disabled}
                  choose={() => onChange(entry.id)}
                />
              ))}
            </ul>
          </>
        )}
      </div>
      {warning ? (
        <p className="text-xs text-warning" role="status">
          {warning}
        </p>
      ) : null}
    </div>
  );
}
