// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";

import { ContextPageView } from "./context-page-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

type Props = ComponentProps<typeof ContextPageView>;
type Data = NonNullable<Props["data"]>;
type Source = NonNullable<Data["source"]>;
type Query = Props["query"];

const id = (n: number) => `57800000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sourceId = id(3);
const [currentId, olderId, pinnedId, grantId] = [id(4), id(5), id(6), id(7)];
const instant = "2032-01-02T12:00:00.000Z";
const source: Source = {
  current_revision_id: currentId,
  file_path: "docs/design.md",
  github_installation_id: id(8),
  grant_id: grantId,
  grant_version: 3,
  id: sourceId,
  last_successful_sync_at: instant,
  last_sync_attempt_at: instant,
  repository_id: id(9),
  status: "synced",
  upstream_repository_id: 21,
};
const revision = (revisionId: string): NonNullable<Data["revision"]> => ({
  content_bytes: 128,
  content_purged_at: null,
  content_sha256: "b".repeat(64),
  created_at: instant,
  id: revisionId,
  media_type: "text/markdown",
  source_id: sourceId,
  upstream_revision: revisionId.slice(-1).repeat(40),
  upstream_updated_at: instant,
});
const grant = { expiresAt: instant, principalName: "Docs reader", published: true };
const repositoryOption = {
  grant,
  grant_id: grantId,
  grant_version: 3,
  repository_full_name: "atlas/design",
  repository_id: id(9),
};
const nothing: Data = {
  access: { [sourceId]: "available" },
  history: [],
  items: [],
  nextOption: undefined,
  nextRevision: undefined,
  nextSource: undefined,
  options: [],
  optionsUnavailable: false,
  pinnedRevision: null,
  publishedDocuments: [{ revisionId: pinnedId, sourceId }],
  releaseNumber: 4,
  repositoryNames: { [sourceId]: "atlas/design" },
  revision: null,
  source: null,
  sourceGrant: null,
};
const detail: Data = {
  ...nothing,
  history: [revision(currentId), revision(olderId)],
  revision: revision(currentId),
  source,
  sourceGrant: grant,
};

function show(props: { data: Data | null; factory?: string; isOperator?: boolean; query: Query }) {
  render(
    <ContextPageView
      data={props.data}
      query={props.query}
      scope={{
        factory: {
          id: props.factory ?? id(2),
          isDefault: true,
          name: "Design",
          status: "active",
        },
        isOperator: props.isOperator ?? true,
        workspaceId: id(1),
        workspaceSlug: "atlas",
      }}
    />,
  );
}

/** The query of a link into Context, or null when the page does not show the link. */
function link(name: string | RegExp) {
  const anchor = screen.queryByRole("link", { name });
  if (!anchor) return null;
  const url = new URL(anchor.getAttribute("href")!, "https://wallie.test");
  expect(url.pathname).toBe("/w/atlas/context");
  return Object.fromEntries(url.searchParams);
}

/** The place in the two independently paged lists: sources, and repository choices. */
const place = fc
  .record({ choices: fc.option(fc.tuple(fc.uuid(), fc.uuid())), sources: fc.option(fc.uuid()) })
  .map(({ choices, sources }) => ({
    ...(sources ? { after: sources } : {}),
    ...(choices ? { grantAfter: choices[0], repoAfter: choices[1] } : {}),
  }));

setUpOverlayDom();

describe("Context paging", () => {
  it("keeps the place in the repository choices on the link to more sources", () => {
    fc.assert(
      fc.property(fc.uuid(), place, fc.uuid(), (factory, query, next) => {
        try {
          show({ data: { ...nothing, items: [source], nextSource: next }, factory, query });
          expect(link("More sources")).toEqual({ factory, ...query, after: next });
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  });

  // Fix: 1dc0e119 (#931)
  it("keeps the factory and the sources page on every link that pages the repository choices", () => {
    fc.assert(
      fc.property(fc.uuid(), place, fc.uuid(), fc.boolean(), (factory, query, next, listed) => {
        const sources = "after" in query ? { after: query.after } : {};
        const items = listed ? [source] : [];
        try {
          const nextOption = { ...repositoryOption, grant_id: next, repository_id: next };
          show({
            data: { ...nothing, items, nextOption, options: [repositoryOption] },
            factory,
            query,
          });
          const add = screen.queryByRole("button", { name: "Add source" });
          if (add?.getAttribute("type") === "button") fireEvent.click(add);
          const more = link("More repositories");
          if (more)
            expect(more).toEqual({ factory, ...sources, grantAfter: next, repoAfter: next });
          // Past the last source the page has no add form; every other list offers the next choices.
          else expect(!listed && "after" in query).toBe(true);
          cleanup();

          show({ data: { ...nothing, items }, factory, query });
          const back = link("Back to first repository choices");
          if (back) expect(back).toEqual({ factory, ...sources });
          else expect("grantAfter" in query && (listed || !("after" in query))).toBe(false);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  }, 20_000);

  // Fix: 1dc0e119 (#931)
  it("leads from every empty sources page back to the first one, keeping the factory and the repository choices", () => {
    fc.assert(
      fc.property(fc.uuid(), place, fc.boolean(), (factory, query, canAdd) => {
        try {
          show({
            data: { ...nothing, options: canAdd ? [repositoryOption] : [] },
            factory,
            query,
          });
          const past = "after" in query;
          expect(link("Back to first page")).toEqual(
            past
              ? {
                  factory,
                  ...("grantAfter" in query
                    ? { grantAfter: query.grantAfter, repoAfter: query.repoAfter }
                    : {}),
                }
              : null,
          );
          expect(Boolean(screen.queryByText("No context sources yet"))).toBe(!past);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  }, 20_000);
});

describe("Context source page", () => {
  // Fix: 42b07149 (#945)
  it("keeps the factory and both list positions on every link back to the list and to another revision", () => {
    const view = fc.record({
      before: fc.option(fc.uuid(), { nil: undefined }),
      isOperator: fc.boolean(),
      missing: fc.boolean(),
      selected: fc.constantFrom(undefined, currentId, olderId),
    });
    fc.assert(
      fc.property(fc.uuid(), place, view, (factory, query, view) => {
        const { before, isOperator, missing, selected } = view;
        const shown = selected ?? currentId;
        const list = { factory, ...query };
        try {
          show({
            data: missing
              ? nothing
              : { ...detail, nextRevision: olderId, revision: revision(shown) },
            factory,
            isOperator,
            query: { ...query, before, revision: selected, source: sourceId },
          });
          expect(link("Back to context")).toEqual(list);
          if (missing) return;
          const at = { ...list, source: sourceId };
          const other = shown === currentId ? olderId : currentId;
          expect(link(`Select revision ${other.slice(-1).repeat(12)}`)).toEqual({
            ...at,
            ...(before ? { before } : {}),
            revision: other,
          });
          expect(link("View pinned revision")).toEqual({ ...at, revision: pinnedId });
          expect(link("Older revisions")).toEqual({
            ...at,
            ...(selected ? { revision: selected } : {}),
            before: olderId,
          });
          expect(link("exact revision link")).toEqual(
            isOperator ? null : { ...at, revision: shown },
          );
        } finally {
          cleanup();
        }
      }),
      { numRuns: 40 },
    );
  }, 20_000);

  // Fix: 42b07149 (#945)
  it("carries the factory and both list positions into every source it lists", () => {
    fc.assert(
      fc.property(fc.uuid(), place, (factory, query) => {
        try {
          show({ data: { ...nothing, items: [source] }, factory, query });
          expect(link(/^docs\/design\.md/)).toEqual({ factory, ...query, source: sourceId });
        } finally {
          cleanup();
        }
      }),
      { numRuns: 20 },
    );
  }, 20_000);

  // Fix: 835e8bd0 (#980)
  it("reports lost access only when the source or its access says revoked, never for missing grant details alone", () => {
    const state = fc.record({
      access: fc.constantFrom("available", "available", "unavailable", "access_revoked", undefined),
      grantShown: fc.boolean(),
      isOperator: fc.boolean(),
      saved: fc.constantFrom(
        "synced",
        "stale",
        "pending",
        "upstream_deleted",
        "access_revoked",
        "deleted",
      ),
    });
    fc.assert(
      fc.property(state, ({ access, grantShown, isOperator, saved }) => {
        try {
          show({
            data: {
              ...detail,
              access: access ? { [sourceId]: access } : {},
              source: { ...source, status: saved },
              sourceGrant: grantShown ? grant : null,
            },
            isOperator,
            query: { source: sourceId },
          });
          // A removed source has no access left to recover.
          const lost =
            saved === "access_revoked" || (saved !== "deleted" && access === "access_revoked");
          expect(Boolean(screen.queryByRole("link", { name: "Review execution grant" }))).toBe(
            lost,
          );
          expect(Boolean(screen.queryByText(/^Sync needs repository access\./))).toBe(lost);
          expect(Boolean(screen.queryByRole("link", { name: "Fix the grant in step 1" }))).toBe(
            lost,
          );
          expect(
            Boolean(screen.queryByText(/^Couldn’t load this source’s execution grant\./)),
          ).toBe(!lost && !grantShown);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 80 },
    );
  }, 20_000);
});
