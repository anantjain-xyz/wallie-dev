"use client";

import { useId, useMemo, useState, type ReactNode } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import type { ProviderModelCatalogState } from "@/features/settings/model-catalog-picker";
import {
  formatContextLength,
  formatModelPrice,
  type ProviderModelCatalogEntry,
} from "@/lib/agent-config/provider-model-catalog";
import { cn } from "@/lib/utils";

import { botModelCatalogId, botModelOfCatalogId } from "./bot-model-contracts";

const RESULT_LIMIT = 50;

/** The catalog's name, list price and context length of a model; null when unknown. */
export function botModelDetails(entry: ProviderModelCatalogEntry | undefined) {
  if (!entry) return null;
  return [entry.name, formatModelPrice(entry), formatContextLength(entry.contextLength)]
    .filter(Boolean)
    .join(" · ");
}

/** The catalog's details of a bot model id; null when it is unknown or the catalog is not ready. */
export function botModelDetailsOf(catalog: ProviderModelCatalogState, model: string | null) {
  if (model === null || catalog.status !== "ready") return null;
  return botModelDetails(catalog.models.find(({ id }) => id === botModelCatalogId(model)));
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
 * Picks an OpenRouter model a bot can run on, or the default: the default
 * first, then the catalog's listed models that call tools (what
 * `internal.bot_model_problem` accepts), searchable by id or name. Pure: the
 * caller owns the draft and the save. Shared by a bot's Model section and the
 * workspace's Bot model section.
 */
export function BotModelPicker({
  catalog,
  defaultDetails,
  defaultLabel,
  draft,
  error,
  footnote,
  onCancel,
  onPick,
  onSave,
  saved,
  saving,
}: {
  catalog: ProviderModelCatalogState;
  /** What the default option means, under its label. */
  defaultDetails: string;
  /** The first option, which saves null. */
  defaultLabel: string;
  /** The model picked so far; null for the default. */
  draft: string | null;
  /** A save failure, shown above the buttons. */
  error: ReactNode;
  footnote: ReactNode;
  onCancel: () => void;
  /** A model id, or null for the default. */
  onPick: (model: string | null) => void;
  onSave: () => void;
  /** The stored model; saving it again is disabled. */
  saved: string | null;
  saving: boolean;
}) {
  const searchId = useId();
  const [query, setQuery] = useState("");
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

  return (
    <div className="grid min-w-0 gap-3" data-bot-model-picker="">
      <ul className="grid gap-1.5">
        <Choice
          details={defaultDetails}
          disabled={saving}
          label={defaultLabel}
          mono={false}
          onChoose={() => onPick(null)}
          selected={draft === null}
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
                  details={botModelDetails(entry)}
                  disabled={saving}
                  key={model}
                  label={model}
                  mono
                  onChoose={() => onPick(model)}
                  selected={draft === model}
                />
              ))}
            </ul>
          </>
        )}
      </div>
      <p className="text-xs text-muted">{footnote}</p>
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* The pick may be scrolled out of the list, or past its first results. */}
        <p
          className="min-w-0 flex-1 basis-full text-xs text-muted sm:basis-48"
          data-bot-model-draft=""
        >
          Selected:{" "}
          {draft === null ? (
            <span className="font-medium text-foreground">{defaultLabel}</span>
          ) : (
            <span className="font-mono wrap-anywhere text-foreground">{draft}</span>
          )}
        </p>
        <Button
          className="ui-button min-h-9 text-sm"
          disabled={saving}
          onClick={onCancel}
          type="button"
        >
          Cancel
        </Button>
        <Button
          className="ui-button-primary min-h-9 text-sm"
          disabled={saving || draft === saved}
          onClick={onSave}
          type="button"
        >
          <ActionButtonLabel idle="Save model" pending={saving} pendingLabel="Saving…" />
        </Button>
      </div>
    </div>
  );
}
