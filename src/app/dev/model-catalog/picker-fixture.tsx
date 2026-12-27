"use client";

import { useState } from "react";

import { ModelCatalogPicker, ModelCatalogWarning } from "@/features/settings/model-catalog-picker";
import type { AgentProvider } from "@/lib/agent-config/contracts";

export function PickerFixture({
  title,
  provider = "opencode",
  initialModel,
}: {
  title: string;
  provider?: AgentProvider;
  initialModel: string;
}) {
  const [model, setModel] = useState(initialModel);
  return (
    <section className="ui-sheet grid gap-3 p-4 sm:p-5">
      <h2 className="type-label">{title}</h2>
      <p className="font-mono text-xs text-muted">agent_model: {model}</p>
      <ModelCatalogPicker provider={provider} value={model} onChange={setModel} />
      <ModelCatalogWarning provider={provider} value={model} />
    </section>
  );
}
