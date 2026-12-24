"use client";

import { useState } from "react";

import { ThemeToggle } from "@/components/app-shell/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  EmptyStateIllustrationGraphic,
  EMPTY_STATE_ILLUSTRATION_KEYS,
} from "@/components/ui/empty-state-illustrations";
import { EmptyState, ListRow, ListSheet } from "@/components/ui/page-sections";

const VARIANTS: { description: string; title: string }[] = [
  { description: "A calm, centered sheet for a primary page list.", title: "All caught up" },
  { description: "Embedded inside an existing card or table surface.", title: "Nothing here yet" },
];

export function EmptyStatesPreview() {
  const [showChildren, setShowChildren] = useState(true);

  return (
    <main className="mx-auto max-w-[1080px] px-4 py-8 sm:px-8" id="main-content">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="type-page-title">Empty states</h1>
          <p className="type-secondary mt-2 max-w-[65ch] text-muted">
            Visual review fixture for the shared <code>EmptyState</code> treatment across surfaces,
            densities, and the full illustration set. Toggle the theme to check light and dark.
          </p>
        </div>
        <ThemeToggle />
      </div>

      <section className="mt-8 space-y-4" aria-labelledby="illustrations-heading">
        <h2 className="text-sm font-semibold text-foreground" id="illustrations-heading">
          Illustration kit
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {EMPTY_STATE_ILLUSTRATION_KEYS.map((key) => (
            <div className="ui-sheet flex flex-col items-center gap-2 px-3 py-5" key={key}>
              <EmptyStateIllustrationGraphic name={key} />
              <p className="type-annotation text-muted">{key}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-10 space-y-4" aria-labelledby="variants-heading">
        <h2 className="text-sm font-semibold text-foreground" id="variants-heading">
          Surfaces &amp; densities
        </h2>
        <div className="grid gap-4 lg:grid-cols-2">
          {VARIANTS.map((variant, index) => (
            <EmptyState
              action={
                <Button className="ui-button" type="button">
                  Primary action
                </Button>
              }
              description={variant.description}
              illustration={EMPTY_STATE_ILLUSTRATION_KEYS[index]}
              key={variant.title}
              title={variant.title}
            />
          ))}
          <EmptyState
            description="The embedded variant drops its own border."
            illustration="inbox-clear"
            surface="embedded"
            title="Embedded, default density"
          >
            <div className="p-4 text-sm text-muted">Children render below the rule.</div>
          </EmptyState>
          <EmptyState
            density="compact"
            description="Smaller graphic and tighter rhythm for nested sub-tables."
            illustration="shield-idle"
            title="Compact density"
          />
        </div>
      </section>

      <section className="mt-10 space-y-4" aria-labelledby="children-heading">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground" id="children-heading">
            Children slot &amp; ListSheet empty
          </h2>
          <Button
            className="ui-button"
            onClick={() => setShowChildren((value) => !value)}
            type="button"
          >
            Toggle children
          </Button>
        </div>
        {showChildren ? (
          <EmptyState
            action={
              <Button className="ui-button" type="button">
                Do the thing
              </Button>
            }
            description="A follow-up panel can sit below the centered hero."
            illustration="blueprint"
            title="With a follow-up panel"
          >
            <ul aria-label="Presets" className="divide-y divide-border">
              <li className="px-4 py-3 text-sm">Suggested preset one</li>
              <li className="px-4 py-3 text-sm">Suggested preset two</li>
            </ul>
          </EmptyState>
        ) : null}
        <ListSheet
          empty={
            <EmptyState
              density="compact"
              illustration="search-empty"
              surface="embedded"
              title="No rows in this sheet"
            />
          }
          label="Fixture list"
        >
          <ListRow name="Hidden row" />
        </ListSheet>
      </section>
    </main>
  );
}
