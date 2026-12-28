"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";

import { formatUtcDate } from "@/components/insights/format";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { GlassFill } from "@/components/ui/glass";
import { ContentSection } from "@/components/ui/page-sections";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  benchmarkModelPriceResponseSchema,
  benchmarkModelPriceUpdateSchema,
  type BenchmarkModelPrice,
  type BenchmarkModelPriceUpdate,
} from "@/lib/benchmark-model-prices/contracts";
import { cn } from "@/lib/utils";

import {
  MODEL_PRICES_ANCHOR,
  MODEL_PRICES_HEADING,
  modelPriceNeedsAttention,
  modelPriceStatusText,
  perMillion,
  type ModelPriceRow,
} from "./benchmark-model-price-model";

const savedText = "Price saved. It applies to comparisons frozen from now on.";

const priceRules =
  "Up to six decimal places, at most $100,000 per million tokens. Leave cached input blank to bill cached tokens at the input price.";

function PriceFacts({ label, price }: { label: string; price: ModelPriceRow["current"] }) {
  if (!price) return null;
  return (
    <div className="min-w-0 space-y-1">
      <h4 className="type-label text-muted">{label}</h4>
      <dl className="type-secondary grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        <dt className="text-muted">Input</dt>
        <dd className="tabular-nums">{perMillion(price.inputUsdPerMillion)}</dd>
        <dt className="text-muted">Cached input</dt>
        <dd className="tabular-nums">
          {perMillion(price.cachedInputUsdPerMillion) ?? "Billed at the input price"}
        </dd>
        <dt className="text-muted">Output</dt>
        <dd className="tabular-nums">{perMillion(price.outputUsdPerMillion)}</dd>
        <dt className="text-muted">Source</dt>
        <dd className="[overflow-wrap:anywhere]">{price.sourceNote}</dd>
        <dt className="text-muted">Entered</dt>
        <dd>
          <time dateTime={price.createdAt}>{formatUtcDate(price.createdAt)}</time> · Revision{" "}
          {price.revision}
        </dd>
      </dl>
    </div>
  );
}

function readText(fields: FormData, name: string) {
  return String(fields.get(name) ?? "").trim();
}

/** Compares two plain decimal amounts by value, so "10" equals "10.000000". */
function sameAmount(left: string | null, right: string | null) {
  if (left === null || right === null) return left === right;
  const canonical = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return `${whole.replace(/^0+(?=\d)/, "")}.${fraction.replace(/0+$/, "")}`;
  };
  return canonical(left) === canonical(right);
}

/**
 * A save whose response was lost may still have been stored. The stored price
 * is that save when it is a newer revision carrying exactly what was sent.
 */
function storedPriceIsUpdate(price: BenchmarkModelPrice | null, update: BenchmarkModelPriceUpdate) {
  return (
    price !== null &&
    price.modelKey === update.modelKey &&
    price.revision > update.expectedRevision &&
    sameAmount(price.inputUsdPerMillion, update.inputUsdPerMillion) &&
    sameAmount(price.cachedInputUsdPerMillion, update.cachedInputUsdPerMillion) &&
    sameAmount(price.outputUsdPerMillion, update.outputUsdPerMillion) &&
    price.sourceNote === update.sourceNote
  );
}

/** The stored price read again after a save failed or conflicted. */
type StoredPrice =
  | { kind: "loading" }
  | { kind: "loaded"; price: BenchmarkModelPrice | null }
  | { kind: "failed"; update: BenchmarkModelPriceUpdate; mayBeStored: boolean };

function StoredPriceNote({
  onCheckAgain,
  stored,
}: {
  onCheckAgain: () => void;
  stored: StoredPrice | null;
}) {
  if (!stored) return null;
  if (stored.kind === "loading") {
    return (
      <p className="type-secondary text-muted" role="status">
        Checking the saved price…
      </p>
    );
  }
  if (stored.kind === "failed") {
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <p className="type-secondary min-w-0 text-muted" role="status">
          The saved price could not be checked, so saving is paused. Your entries are kept.
        </p>
        <Button className="ui-button min-h-11 sm:min-h-0" onClick={onCheckAgain} type="button">
          Check again
        </Button>
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-2 rounded-content border border-border bg-control-hover px-3 py-2">
      <p className="type-secondary" role="status">
        {stored.price
          ? `The saved price is now revision ${stored.price.revision}. Check it, then save again to replace it. Your entries are kept.`
          : "No price is saved for this model yet. Check your entries, then save again."}
      </p>
      <PriceFacts label="Saved price" price={stored.price} />
    </div>
  );
}

function PriceLoadFailed() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5" role="alert">
      <p className="type-secondary min-w-0">
        Model prices could not be loaded. The results above don’t depend on them.
      </p>
      <Button
        className="ui-button min-h-11 sm:min-h-0"
        disabled={pending}
        onClick={() => startTransition(() => router.refresh())}
        type="button"
      >
        <ActionButtonLabel idle="Try again" pending={pending} pendingLabel="Trying again…" />
      </Button>
    </div>
  );
}

export function BenchmarkModelPrices({
  canManage,
  loadFailed = false,
  rows,
  workspaceId,
}: {
  /** Owners and admins may save prices; everyone else sees them read-only. */
  canManage: boolean;
  /** The price read failed, so current and pinned prices are unknown. */
  loadFailed?: boolean;
  rows: readonly ModelPriceRow[];
  workspaceId: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<ModelPriceRow | null>(null);
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [stored, setStored] = useState<StoredPrice | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  // Opening or closing the dialog bumps this, so a late reload is ignored.
  const reloadToken = useRef(0);
  // Entries typed after a save was sent are newer than that save.
  const editedSinceSave = useRef(false);
  // The HTTP status of the last save, or null when no response arrived.
  const saveStatus = useRef<number | null>(null);
  const rulesId = useId();

  /*
   * A failed or conflicting save leaves the stored price uncertain. Read it
   * again so the next save sends the stored revision; the typed values stay.
   */
  async function reloadStoredPrice(update: BenchmarkModelPriceUpdate, mayBeStored: boolean) {
    const { modelKey } = update;
    const token = ++reloadToken.current;
    setStored({ kind: "loading" });
    try {
      const response = await fetch(
        `/api/workspaces/${workspaceId}/benchmark-model-prices?${new URLSearchParams({ modelKey })}`,
        { cache: "no-store" },
      );
      const parsed = benchmarkModelPriceResponseSchema.safeParse(
        response.ok ? await response.json() : null,
      );
      if (!parsed.success) throw new Error("The saved price could not be read.");
      if (token !== reloadToken.current) return;
      const price = parsed.data.price;
      if (mayBeStored && !editedSinceSave.current && storedPriceIsUpdate(price, update)) {
        // The save was stored after all; saving again would only duplicate it.
        setMessage({ kind: "success", text: savedText });
        setStored(null);
        setEditing(null);
        router.refresh();
        return;
      }
      // Only the note and the next save's revision change; the form keeps its draft.
      setStored({ kind: "loaded", price });
    } catch (error) {
      if (token !== reloadToken.current) return;
      console.error("[benchmarks] could not reload the model price", error);
      setStored({ kind: "failed", update, mayBeStored });
    }
  }

  const action = useApiAction<unknown, [BenchmarkModelPriceUpdate]>({
    call: async (update) => {
      saveStatus.current = null;
      const response = await fetch(`/api/workspaces/${workspaceId}/benchmark-model-prices`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
      saveStatus.current = response.status;
      return response;
    },
    errorText: "Could not save the model price.",
    setFlashMessage: setMessage,
    successText: savedText,
    onError: (_message, _error, [update]) => {
      // A 4xx answer is a definite rejection: a matching stored price is someone else's.
      const status = saveStatus.current;
      return reloadStoredPrice(update, status === null || status < 400 || status >= 500);
    },
    onSuccess: (payload) => {
      if (!benchmarkModelPriceResponseSchema.safeParse(payload).success)
        throw new Error("The saved price could not be read. Reload to check it.");
      setEditing(null);
      router.refresh();
    },
  });

  if (!rows.length) return null;

  // Until the stored price is known, a save could not send its revision.
  const savingPaused = stored?.kind === "loading" || stored?.kind === "failed";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || savingPaused) return;
    const fields = new FormData(event.currentTarget);
    const cached = readText(fields, "cachedInputUsdPerMillion");
    const parsed = benchmarkModelPriceUpdateSchema.safeParse({
      modelKey: editing.modelKey,
      expectedRevision: (stored?.kind === "loaded" ? stored.price : editing.current)?.revision ?? 0,
      inputUsdPerMillion: readText(fields, "inputUsdPerMillion"),
      cachedInputUsdPerMillion: cached ? cached : null,
      outputUsdPerMillion: readText(fields, "outputUsdPerMillion"),
      sourceNote: readText(fields, "sourceNote"),
    });
    if (!parsed.success) {
      setMessage({
        kind: "error",
        text: parsed.error.issues[0]?.message ?? "Check the prices and source note.",
      });
      return;
    }
    setMessage(null);
    editedSinceSave.current = false;
    void action.run(parsed.data);
  }

  // Without prices, every row would wrongly read as having no price entered.
  if (loadFailed) {
    return (
      <ContentSection
        description="Priced cost is the tokens measured in each trial × the price entered for its model."
        headingId={MODEL_PRICES_HEADING}
        id={MODEL_PRICES_ANCHOR}
        title="Model prices"
      >
        <div className="ui-sheet min-w-0">
          <PriceLoadFailed />
        </div>
      </ContentSection>
    );
  }

  const missing = rows.some(modelPriceNeedsAttention);
  return (
    <ContentSection
      description={
        <>
          Priced cost is the tokens measured in each trial × the price entered for its model. A
          comparison keeps the prices that were current when it was frozen, so a new price applies
          only to comparisons frozen after it is saved.
          {missing ? " To get priced cost here, save a price and freeze a new comparison." : null}
        </>
      }
      headingId={MODEL_PRICES_HEADING}
      id={MODEL_PRICES_ANCHOR}
      title="Model prices"
    >
      <div className="ui-sheet min-w-0 divide-y divide-border">
        {!editing && message ? (
          <div className="p-4 sm:px-5">
            <InlineActionMessage message={message} />
          </div>
        ) : null}
        {rows.map((row, index) => {
          const headingId = `${MODEL_PRICES_ANCHOR}-model-${index}`;
          const label = row.current ? "Update price" : "Enter price";
          return (
            <article
              aria-labelledby={headingId}
              className="min-w-0 space-y-3 p-4 sm:p-5"
              key={row.modelKey}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <h3 className="type-label font-mono [overflow-wrap:anywhere]" id={headingId}>
                    {row.modelKey}
                  </h3>
                  <p className="type-secondary text-muted">
                    {row.configurationCount === 1
                      ? "1 configuration on this page"
                      : `${row.configurationCount} configurations on this page`}
                    {row.unavailableCount
                      ? `, ${row.unavailableCount} with cost unavailable`
                      : null}
                  </p>
                </div>
                {canManage ? (
                  <Button
                    aria-haspopup="dialog"
                    aria-label={`${label} for ${row.modelKey}`}
                    className="ui-button min-h-11 sm:min-h-0"
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      reloadToken.current += 1;
                      setMessage(null);
                      setStored(null);
                      setEditing(row);
                    }}
                    type="button"
                  >
                    {label}
                  </Button>
                ) : null}
              </div>
              <p
                className={cn(
                  "type-secondary rounded-content border px-3 py-2",
                  modelPriceNeedsAttention(row)
                    ? "border-warning/40 bg-warning-soft text-foreground"
                    : "border-border bg-control-hover",
                )}
              >
                {modelPriceStatusText(row)}
              </p>
              {row.pinned || row.current ? (
                <div className="grid min-w-0 gap-4 md:grid-cols-2">
                  {row.pinned && row.current?.id !== row.pinned.id ? (
                    row.pinnedPrice ? (
                      <PriceFacts
                        label={
                          row.pricedCount ? "Used by this comparison" : "Pinned by this comparison"
                        }
                        price={row.pinnedPrice}
                      />
                    ) : (
                      <p className="type-secondary text-muted">
                        Pinned in this comparison: revision {row.pinned.revision}, entered{" "}
                        <time dateTime={row.pinned.createdAt}>
                          {formatUtcDate(row.pinned.createdAt)}
                        </time>
                        .
                      </p>
                    )
                  ) : null}
                  <PriceFacts
                    label={
                      row.current?.id === row.pinned?.id
                        ? row.pricedCount
                          ? "Current price, used here"
                          : "Current price, pinned here"
                        : row.pinned
                          ? "Current price, for future comparisons"
                          : "Current price"
                    }
                    price={row.current}
                  />
                </div>
              ) : null}
            </article>
          );
        })}
        {canManage ? null : (
          <p className="type-secondary px-4 py-3 text-muted sm:px-5">
            Only workspace owners and admins can enter model prices.
          </p>
        )}
      </div>
      <Dialog
        onOpenChange={(open) => {
          if (open || action.isBusy) return;
          // The saved price may be newer than the one this page shows, even if it hasn't loaded.
          if (stored) router.refresh();
          reloadToken.current += 1;
          setEditing(null);
          setMessage(null);
          setStored(null);
        }}
        open={editing !== null}
      >
        <DialogContent
          description={
            editing && (
              <>
                <span className="block font-mono font-semibold text-foreground [overflow-wrap:anywhere]">
                  {editing.modelKey}
                </span>
                <span className="mt-2 block">
                  Saving adds a new price revision. Comparisons already frozen keep the price they
                  pinned; this price applies to comparisons frozen after it is saved.
                </span>
              </>
            )
          }
          dismissible={!action.isBusy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
          title={editing?.current ? "Update model price" : "Enter model price"}
        >
          {editing ? (
            <form
              className="space-y-4"
              onChange={() => {
                editedSinceSave.current = true;
                setMessage(null);
              }}
              onSubmit={submit}
            >
              <InlineActionMessage message={message} />
              <StoredPriceNote
                onCheckAgain={() => {
                  if (stored?.kind === "failed")
                    void reloadStoredPrice(stored.update, stored.mayBeStored);
                }}
                stored={stored}
              />
              <fieldset
                aria-busy={action.isBusy}
                className="min-w-0 space-y-4"
                disabled={action.isBusy}
              >
                <fieldset
                  aria-describedby={rulesId}
                  className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3"
                >
                  <legend className="type-label mb-1.5 text-muted">USD per million tokens</legend>
                  {(
                    [
                      ["inputUsdPerMillion", "Input", editing.current?.inputUsdPerMillion, true],
                      [
                        "cachedInputUsdPerMillion",
                        "Cached input (optional)",
                        editing.current?.cachedInputUsdPerMillion,
                        false,
                      ],
                      ["outputUsdPerMillion", "Output", editing.current?.outputUsdPerMillion, true],
                    ] as const
                  ).map(([name, label, value, required]) => (
                    <label className="type-label grid gap-1.5" key={name}>
                      {label}
                      <input
                        autoComplete="off"
                        className="ui-input w-full min-w-0 tabular-nums"
                        defaultValue={value ?? ""}
                        inputMode="decimal"
                        maxLength={13}
                        name={name}
                        pattern="\d{1,6}(\.\d{1,6})?"
                        required={required}
                        spellCheck={false}
                        title="Use a plain dollar amount with up to six decimal places."
                      />
                    </label>
                  ))}
                  <p className="type-label text-muted sm:col-span-3" id={rulesId}>
                    {priceRules}
                  </p>
                </fieldset>
                <label className="type-label grid gap-1.5">
                  Source note
                  <input
                    autoComplete="off"
                    className="ui-input w-full min-w-0"
                    defaultValue={editing.current?.sourceNote ?? ""}
                    maxLength={200}
                    name="sourceNote"
                    placeholder="For example, provider price list on 3 Dec 2026"
                    required
                  />
                </label>
              </fieldset>
              <DialogFooter>
                <DialogClose className="ui-button" disabled={action.isBusy}>
                  <GlassFill />
                  Cancel
                </DialogClose>
                <Button
                  className="ui-button ui-button-primary"
                  disabled={action.isBusy || savingPaused}
                  type="submit"
                >
                  <ActionButtonLabel
                    idle="Save price"
                    pending={action.isBusy}
                    pendingLabel="Saving price…"
                  />
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </ContentSection>
  );
}
