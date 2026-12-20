import type { ReactNode } from "react";

import { FixtureModel } from "../fixture-model";

function Scenario({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <h2 className="type-section-title">{title}</h2>
      {children}
    </section>
  );
}

/**
 * The Model section of a bot's settings dialog: the default, a chosen model,
 * the picker and its failures. The picker works; Save model stores nothing.
 */
export default function BotModelFixturePage() {
  return (
    <main className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-10 px-4 py-8">
      <header className="grid gap-1">
        <h1 className="type-title">Bot model fixtures</h1>
        <p className="text-sm text-muted">
          The Model section of a bot’s settings with a fixture model catalog. No sign-in or
          database.
        </p>
      </header>
      <Scenario title="Wallie’s default">
        <FixtureModel loaded={{ phase: "ready", saved: { model: null, revision: 0 } }} />
      </Scenario>
      <Scenario title="A chosen model">
        <FixtureModel
          loaded={{ phase: "ready", saved: { model: "anthropic/claude-opus-5.5", revision: 2 } }}
        />
      </Scenario>
      <Scenario title="Choosing a model">
        <FixtureModel
          choosing={{ draft: "openai/gpt-6.2-sol" }}
          loaded={{ phase: "ready", saved: { model: null, revision: 0 } }}
        />
      </Scenario>
      <Scenario title="Saving">
        <FixtureModel
          choosing={{ draft: "qwen/qwen4-coder" }}
          loaded={{ phase: "ready", saved: { model: null, revision: 0 } }}
          saving
        />
      </Scenario>
      <Scenario title="A model refused at save">
        <FixtureModel
          choosing={{ draft: "moonshotai/kimi-k2.5" }}
          loaded={{ phase: "ready", saved: { model: "anthropic/claude-opus-5.5", revision: 2 } }}
          saveError="invalid_model"
        />
      </Scenario>
      <Scenario title="A change from another tab">
        <FixtureModel
          loaded={{ phase: "ready", saved: { model: "openai/gpt-6.3-astra", revision: 4 } }}
          saveError="stale"
        />
      </Scenario>
      <Scenario title="The saved model was dropped by OpenRouter">
        <FixtureModel
          loaded={{ phase: "ready", saved: { model: "acme/retired-model", revision: 1 } }}
        />
      </Scenario>
      <Scenario title="Choosing while the model list is unavailable">
        <FixtureModel
          catalog={{ status: "unavailable" }}
          choosing={{ draft: null }}
          loaded={{ phase: "ready", saved: { model: "openai/gpt-6.2-sol", revision: 1 } }}
        />
      </Scenario>
      <Scenario title="An archived bot">
        <FixtureModel
          archived
          loaded={{ phase: "ready", saved: { model: "openai/gpt-6.2-sol", revision: 1 } }}
        />
      </Scenario>
      <Scenario title="Loading">
        <FixtureModel loaded={{ phase: "loading" }} />
      </Scenario>
      <Scenario title="Could not load">
        <FixtureModel loaded={{ phase: "failed", error: "network" }} />
      </Scenario>
    </main>
  );
}
