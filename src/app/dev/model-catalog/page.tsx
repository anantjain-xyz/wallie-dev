import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";

import { FixtureModelCatalog } from "./fixture-catalog";
import { PickerFixture } from "./picker-fixture";

export default function ModelCatalogFixturePage() {
  if (isProductionDeploy()) notFound();

  return (
    <FixtureModelCatalog>
      <main className="mx-auto grid w-full max-w-3xl gap-8 px-4 py-8">
        <header className="grid gap-1">
          <h1 className="type-title">Model catalog fixtures</h1>
          <p className="text-sm text-muted">
            OpenCode and Pi model pickers with a fixture OpenRouter catalog. No sign-in or
            database.
          </p>
        </header>
        <PickerFixture
          title="Following the recommendation"
          initialModel="openrouter/anthropic/claude-opus-5.5"
        />
        <PickerFixture
          title="A saved model OpenRouter does not list"
          initialModel="openrouter/acme/typo-model"
        />
        <PickerFixture
          title="A saved model OpenRouter dropped"
          provider="pi"
          initialModel="openrouter/acme/retired-model"
        />
      </main>
    </FixtureModelCatalog>
  );
}
