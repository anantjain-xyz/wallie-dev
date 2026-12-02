"use client";

import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";

/**
 * The definition reads top to bottom in the order it is worked on. Every
 * editable section, and each read-only panel it produces, is listed here once
 * so the page, its "On this page" list, and validation all agree on the order.
 */
export const definitionSections = [
  { key: "stages", title: "Stages" },
  { key: "repositories", title: "Repositories" },
  { key: "runtime", title: "Runtime" },
  { key: "agent", title: "Agent & skills" },
  { key: "tools", title: "Tools & access" },
  { key: "policies", title: "Policies" },
  { key: "routing", title: "Model routing" },
] as const;

export type DefinitionSectionKey = (typeof definitionSections)[number]["key"];

export function definitionSectionId(key: string) {
  return `definition-section-${key}`;
}

/** Top-level definition fields each section edits. */
const sectionFields = {
  stages: ["pipeline", "stages", "operatingRulesMd"],
  repositories: ["repository", "writableRepositories", "readContextRepositories"],
  runtime: ["sandboxProvider", "agent"],
  agent: ["implementationAgent", "skills", "scorerRevisionIds"],
  tools: ["executionGrant", "credentialBindingId", "mcpBindings", "contextDocuments"],
  policies: ["executionPolicy", "deliveryPolicy"],
  routing: ["modelRouting"],
} satisfies Record<DefinitionSectionKey, readonly string[]>;

const fieldSection = new Map<string, DefinitionSectionKey>([
  ...definitionSections.flatMap(({ key }) =>
    sectionFields[key].map((field) => [field, key] as const),
  ),
  ["pipelineName", "stages"],
  ["tools", "tools"],
]);

export function definitionSectionForField(field: unknown): DefinitionSectionKey | undefined {
  return typeof field === "string" ? fieldSection.get(field) : undefined;
}

/** Sections whose fields differ between two definitions. */
export function editedDefinitionSections(
  original: SerialFactoryDefinition,
  value: SerialFactoryDefinition,
) {
  const before: Record<string, unknown> = original;
  const after: Record<string, unknown> = value;
  return new Set(
    definitionSections
      .filter(({ key }) =>
        sectionFields[key].some(
          (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
        ),
      )
      .map(({ key }) => key),
  );
}

export {
  ContentSection as DefinitionSection,
  SectionPanel as DefinitionPanel,
} from "@/components/ui/page-sections";
export {
  OnThisPage as DefinitionSectionNav,
  PinnedBar as StickyDefinitionBar,
  type OnThisPageGroup as DefinitionNavGroup,
  type OnThisPageItem as DefinitionNavItem,
} from "@/components/ui/page-sections-client";
