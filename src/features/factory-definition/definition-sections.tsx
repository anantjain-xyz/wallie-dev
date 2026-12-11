"use client";

import type { ReactNode } from "react";

import type { SerialFactoryDefinition } from "@/lib/factory-definitions/schema";
import { cn } from "@/lib/utils";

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

/**
 * Names a group of sections in the page body, matching the group labels in the
 * "On this page" list, and says which copy of the definition the group acts on.
 */
export function DefinitionGroupHeading({
  children,
  divided = false,
  label,
}: {
  children?: ReactNode;
  /** Draws a rule above the heading, for every group after the first. */
  divided?: boolean;
  label: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1",
        divided && "border-t border-border pt-6",
      )}
    >
      <p className="type-label uppercase tracking-wide text-muted">{label}</p>
      {children ? <p className="type-secondary min-w-0 text-muted">{children}</p> : null}
    </div>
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
