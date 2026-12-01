"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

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

/** A numbered, top-level section of the page. Never nests a sheet itself. */
export function DefinitionSection({
  actions,
  children,
  description,
  headingId,
  id,
  number,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  description?: ReactNode;
  headingId: string;
  id: string;
  number?: number;
  title: string;
}) {
  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-4" id={id}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h2
            className="type-section-title flex items-baseline gap-2.5 text-foreground"
            id={headingId}
            tabIndex={-1}
          >
            {number ? (
              <span aria-hidden="true" className="font-mono text-[13px] font-medium text-muted">
                {number}
              </span>
            ) : null}
            <span>{title}</span>
          </h2>
          {description ? (
            <p className="type-secondary max-w-[65ch] text-muted">{description}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/** A panel inside a section: what the fields above it resolve to, or a check to run. */
export function DefinitionPanel({
  actions,
  anchorId,
  children,
  readOnly = false,
  tagline,
  title,
}: {
  actions?: ReactNode;
  anchorId?: string;
  children: ReactNode;
  readOnly?: boolean;
  tagline?: ReactNode;
  title: string;
}) {
  return (
    <section className="min-w-0 space-y-2" id={anchorId}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {tagline ? <p className="type-annotation text-muted">{tagline}</p> : null}
        </div>
        {readOnly || actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {readOnly ? (
              <span className="type-annotation rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
                Read-only
              </span>
            ) : null}
            {actions}
          </div>
        ) : null}
      </header>
      {children}
    </section>
  );
}

export type DefinitionNavItem = {
  id: string;
  label: string;
  number?: number;
  badge?: { tone: "edited" | "issue" | "neutral"; text: string };
};
export type DefinitionNavGroup = { label: string; items: DefinitionNavItem[] };

const badgeTones = {
  edited: "bg-accent-soft text-accent",
  issue: "bg-danger-soft text-danger",
  neutral: "bg-control-muted text-muted",
} as const;

export function DefinitionSectionNav({ groups }: { groups: readonly DefinitionNavGroup[] }) {
  const [active, setActive] = useState<string | null>(null);
  const ids = groups.flatMap(({ items }) => items.map(({ id }) => id)).join(" ");

  useEffect(() => {
    if (!("IntersectionObserver" in window)) return;
    // An observer reports only the sections that crossed a threshold, so keep the full set
    // of those in view and mark the first of them in page order.
    const order = ids.split(" ");
    const inView = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting) inView.add(target.id);
          else inView.delete(target.id);
        }
        setActive(order.find((id) => inView.has(id)) ?? null);
      },
      { rootMargin: "-140px 0px -60% 0px", threshold: [0, 1] },
    );
    for (const id of order) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    return () => observer.disconnect();
  }, [ids]);

  return (
    <nav
      aria-label="On this page"
      className="min-w-0 lg:sticky lg:top-[calc(var(--shell-scroll-padding)+16px)] lg:max-h-[calc(100dvh-var(--shell-scroll-padding)-24px)] lg:self-start lg:overflow-y-auto"
    >
      <div className="flex gap-3 overflow-x-auto pb-2 lg:block lg:space-y-4 lg:overflow-visible lg:pb-0">
        {groups.map((group) => (
          <div className="shrink-0" key={group.label}>
            <p className="type-label hidden px-3 pb-1 text-muted lg:block">{group.label}</p>
            <ul aria-label={group.label} className="flex gap-1 lg:block lg:space-y-0.5">
              {group.items.map((item) => (
                <li key={item.id}>
                  <a
                    aria-current={active === item.id ? "location" : undefined}
                    className={cn(
                      "settings-anchor whitespace-nowrap",
                      active === item.id && "settings-anchor-active",
                    )}
                    href={`#${item.id}`}
                  >
                    <span className="flex min-w-0 items-baseline gap-2">
                      {item.number ? (
                        <span
                          aria-hidden="true"
                          className="type-annotation w-4 shrink-0 text-end font-mono"
                        >
                          {item.number}
                        </span>
                      ) : null}
                      <span>{item.label}</span>
                    </span>
                    {item.badge ? (
                      <>
                        {/* Keeps the label and badge as separate words in the link's name. */}{" "}
                        <span
                          className={cn(
                            "type-annotation shrink-0 rounded-full px-1.5 py-px font-medium",
                            badgeTones[item.badge.tone],
                          )}
                        >
                          {item.badge.text}
                        </span>
                      </>
                    ) : null}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

/**
 * Keeps the status and draft actions in reach on a long page. While it is
 * pinned, in-page jumps land below it instead of underneath it.
 *
 * The shell paints this route on the sheet surface, so the pinned bar masks
 * with that colour: a small gap above it, a slight overhang that hides the
 * side rules of the sections scrolling beneath, and a fade below.
 */
export function StickyDefinitionBar({ children }: { children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const measure = () => {
      root.style.scrollPaddingBlockStart =
        getComputedStyle(element).position === "sticky"
          ? `calc(var(--shell-scroll-padding) + ${Math.ceil(element.getBoundingClientRect().height) + 24}px)`
          : "";
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingBlockStart = "";
    };
  }, []);

  return (
    <div
      className="min-w-0 md:sticky md:top-[var(--shell-scroll-padding)] md:z-10 md:-mx-1 md:bg-sheet md:px-1 md:pt-2 md:after:pointer-events-none md:after:absolute md:after:inset-x-0 md:after:top-full md:after:h-6 md:after:bg-[linear-gradient(to_bottom,var(--surface-sheet),transparent)]"
      ref={bar}
    >
      {children}
    </div>
  );
}
