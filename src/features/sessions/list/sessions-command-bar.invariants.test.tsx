// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { use, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createClassStyler,
  lengthInRem,
  type Screen,
} from "@/components/ui/compiled-classes.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import type { SessionStageFacet } from "@/features/sessions/list/data";
import {
  SessionsCommandBar,
  type SessionsCommandBarProps,
} from "@/features/sessions/list/sessions-command-bar";
import { SESSION_LIST_STATUS_OPTIONS } from "@/features/sessions/list/sessions-list-query-state";
import type { SessionListQueryState } from "@/features/sessions/types";

const router = vi.hoisted(() => ({ push: (href: string) => void href }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (href: string) => router.push(href) }),
}));

const defaults: SessionListQueryState = {
  cursor: null,
  query: "",
  scope: "active",
  sort: "updated",
  stageSlug: null,
};
const stages: SessionStageFacet[] = [
  { count: 2, name: "Plan", position: 0, slug: "plan" },
  { count: 1, name: "Build", position: 1, slug: "build" },
];

function commandBar(props: Partial<SessionsCommandBarProps> = {}) {
  return (
    <OverlayProvider>
      <SessionsCommandBar
        queryState={defaults}
        scopeFacets={{ active: 3, all: 5, archived: 2 }}
        stageFacets={stages}
        workspaceSlug="acme"
        {...props}
      />
    </OverlayProvider>
  );
}

/**
 * The bar behind an App Router-like navigation: a push suspends a transition, so the old page
 * stays until the server answers the newest push.
 */
function renderWithServer(initial: SessionListQueryState) {
  cleanup();
  const pushed: SessionListQueryState[] = [];
  let answer = () => {};
  function Page() {
    const [response, setResponse] = useState<Promise<SessionListQueryState> | null>(null);
    router.push = (href) => {
      const params = new URL(href, "http://localhost").searchParams;
      const status = SESSION_LIST_STATUS_OPTIONS.find((option) => option === params.get("status"));
      const next: SessionListQueryState = {
        cursor: params.get("cursor"),
        query: params.get("q") ?? "",
        scope: (params.get("scope") ?? "active") as SessionListQueryState["scope"],
        sort: (params.get("sort") ?? "updated") as SessionListQueryState["sort"],
        stageSlug: params.get("stage"),
        status,
      };
      pushed.push(next);
      setResponse(new Promise((resolve) => (answer = () => resolve(next))));
    };
    return commandBar({ queryState: response ? use(response) : initial });
  }
  render(<Page />);
  return {
    pushed,
    respond: () =>
      act(async () => {
        answer();
      }),
  };
}

const searchBox = () => screen.getByRole<HTMLInputElement>("searchbox");
const submitSearch = () => act(async () => void fireEvent.submit(searchBox().form!));
const type = (value: string) =>
  act(async () => {
    searchBox().focus();
    fireEvent.change(searchBox(), { target: { value } });
  });
const click = (element: Element) => act(async () => void fireEvent.click(element));

async function openPicker(name: string) {
  await click(screen.getByRole("combobox", { name }));
  return screen.getByRole("listbox");
}

setUpOverlayDom();
beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/w/acme/sessions");
});
afterEach(() => window.localStorage.clear());

const respond = fc.constant({ kind: "respond" } as const);
const query = fc.constantFrom("alpha", "beta", "#42", "OP-7 crash");

describe("sessions command bar filters", () => {
  const scopeLabels = { active: "Not archived 3", all: "All sessions 5", archived: "Archived 2" };
  const statusLabels = { all: "All statuses", failed: "Failed" };
  const sortLabels = {
    number: "Session number",
    oldest: "Oldest updated",
    updated: "Recently updated",
  };
  const pickers = {
    sort: "Sort sessions",
    stageSlug: "Filter by stage",
    status: "Filter by status",
  };
  const change = fc.oneof(
    fc
      .constantFrom("active", "all", "archived")
      .map((scope) => ({ kind: "scope", scope }) as const),
    fc.constantFrom(null, "plan", "build").map((stage) => ({ kind: "stage", stage }) as const),
    fc.constantFrom("failed", undefined).map((status) => ({ kind: "status", status }) as const),
    fc.constantFrom("number", "updated").map((sort) => ({ kind: "sort", sort }) as const),
  );

  // Fix: e1b040d8 (#447)
  it("navigates to, and shows, the fold of every scope, stage, status and sort change, whenever the server answers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          query: fc.constantFrom("", "alpha"),
          sort: fc.constantFrom("updated", "oldest"),
        }),
        fc.array(fc.oneof({ arbitrary: change, weight: 3 }, { arbitrary: respond, weight: 1 }), {
          maxLength: 5,
        }),
        async (start, steps) => {
          const initial = { ...defaults, ...start } as SessionListQueryState;
          const server = renderWithServer(initial);
          const expected = { ...initial, status: undefined as "failed" | undefined };
          // Two different kinds of change before any answer, then a random tail.
          const rush = [
            { kind: "scope", scope: "all" },
            { kind: "stage", stage: "build" },
          ] as const;
          for (const step of [...rush, ...steps]) {
            if (step.kind === "respond") {
              await server.respond();
            } else if (step.kind === "scope") {
              await click(screen.getByRole("radio", { name: scopeLabels[step.scope] }));
              expected.scope = step.scope;
            } else if (step.kind === "stage") {
              const name = stages.find(({ slug }) => slug === step.stage)?.name ?? "All stages";
              const options = within(await openPicker(pickers.stageSlug)).getAllByRole("option");
              await click(options.find((option) => option.textContent?.startsWith(name))!);
              expected.stageSlug = step.stage;
            } else if (step.kind === "status") {
              const list = await openPicker(pickers.status);
              const name = statusLabels[step.status ?? "all"];
              await click(within(list).getByRole("option", { name }));
              expected.status = step.status;
            } else {
              const list = await openPicker(pickers.sort);
              await click(within(list).getByRole("option", { name: sortLabels[step.sort] }));
              expected.sort = step.sort;
            }
            expect(server.pushed.at(-1)).toEqual(expected);
            const shown = (name: string) => screen.getByRole("combobox", { name }).textContent;
            expect(screen.getByRole("radio", { checked: true }).getAttribute("aria-label")).toBe(
              scopeLabels[expected.scope],
            );
            expect(shown(pickers.sort)).toBe(sortLabels[expected.sort]);
            expect(shown(pickers.status)).toBe(statusLabels[expected.status ?? "all"]);
            expect(shown(pickers.stageSlug)).toBe(
              stages.find(({ slug }) => slug === expected.stageSlug)?.name ?? "All stages",
            );
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("sessions command bar search", () => {
  // Fix: e1b040d8 (#447)
  it("keeps the same focused search input, and what is typed in it, through every answered search", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ later: fc.option(query), query }), { maxLength: 4, minLength: 1 }),
        async (searches) => {
          const server = renderWithServer(defaults);
          const input = searchBox();
          for (const search of searches) {
            await type(search.query);
            await submitSearch();
            if (search.later !== null) await type(search.later);
            await server.respond();
            expect(searchBox()).toBe(input);
            expect(document.activeElement).toBe(input);
            expect(input.value).toBe(search.later ?? search.query);
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: 180db71a (#618)
  it("changes a draft only when the person types or clears it, and always clears it, for every order of edits, submissions and answers", async () => {
    // A search is applied, and shown again, without the spaces around it.
    const typed = fc.oneof(query, fc.constantFrom(" ", " alpha ", "beta  "));
    const step = fc.oneof(
      { arbitrary: typed.map((text) => ({ kind: "type", text }) as const), weight: 4 },
      { arbitrary: fc.constant({ kind: "submit" } as const), weight: 2 },
      { arbitrary: respond, weight: 2 },
      { arbitrary: fc.constant({ kind: "leave" } as const), weight: 2 },
      { arbitrary: fc.constant({ kind: "clear" } as const), weight: 1 },
    );
    // Each of the two reported shapes is mixed into the generated sequences.
    const editedWhilePending = [
      { kind: "type", text: "first" },
      { kind: "submit" },
      { kind: "type", text: "second" },
      { kind: "leave" },
      { kind: "respond" },
    ] as const;
    const neverApplied = [{ kind: "type", text: "unapplied" }, { kind: "clear" }] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 6 }),
        fc.constantFrom(editedWhilePending, neverApplied),
        fc.array(step, { maxLength: 4 }),
        async (before, reported, after) => {
          const server = renderWithServer(defaults);
          let draft = "";
          for (const next of [...before, ...reported, ...after]) {
            if (next.kind === "type") {
              await type(next.text);
              draft = next.text;
            } else if (next.kind === "submit") await submitSearch();
            else if (next.kind === "respond") await server.respond();
            else if (next.kind === "leave") await act(async () => searchBox().blur());
            else if (draft.trim()) {
              const clear = screen.queryByRole("button", { name: "Clear search" });
              expect(clear, `no way to clear the draft ${draft}`).not.toBeNull();
              await click(clear!);
              draft = "";
            }
            expect(searchBox().value.trim()).toBe(draft.trim());
          }
        },
      ),
      {
        numRuns: 25,
        examples: [
          // A second clear, before the first one is answered, then a new draft.
          [
            [
              { kind: "type", text: "beta  " },
              { kind: "submit" },
              { kind: "respond" },
              { kind: "clear" },
            ],
            neverApplied,
            [{ kind: "type", text: "alpha" }, { kind: "respond" }],
          ],
        ],
      },
    );
  });
});

describe("sessions command bar stage picker", () => {
  const word = fc.stringMatching(/^[a-z]{1,8}$/);
  const optionTexts = async (name: string) => {
    const options = within(await openPicker(name)).getAllByRole("option");
    return options.map((option) => option.textContent ?? "");
  };

  // Fix: 15ae8c1c (#228)
  it("lists one factory's stages by pipeline position, then name, for every order in which they load", async () => {
    const facets = fc
      .uniqueArray(fc.record({ name: word, position: fc.nat({ max: 3 }) }), {
        maxLength: 6,
        minLength: 2,
        selector: ({ name }) => name,
      })
      .chain((list) =>
        fc.shuffledSubarray(list, { maxLength: list.length, minLength: list.length }),
      )
      // Two stages that always load in the wrong order, one by position and one by name.
      .map((list) => [
        { name: "zzzzzzzzz", position: 9 },
        ...list,
        { name: "aaaaaaaaa", position: 9 },
      ]);
    await fc.assert(
      fc.asyncProperty(facets, async (list) => {
        cleanup();
        const stageFacets = list.map((stage, index) => ({ ...stage, count: 7, slug: `s${index}` }));
        render(commandBar({ stageFacets }));
        const [all, ...names] = (await optionTexts("Filter by stage")).map((text) =>
          text.replace(/7$/, ""),
        );
        expect(all).toBe("All stages");
        expect([...names].sort()).toEqual(list.map(({ name }) => name).sort());
        const shown = names.map((name) => list.find((stage) => stage.name === name)!);
        for (const [index, stage] of shown.slice(1).entries()) {
          const previous = shown[index]!;
          expect(
            previous.position < stage.position ||
              (previous.position === stage.position && previous.name < stage.name),
            `${previous.name} at ${previous.position} is before ${stage.name} at ${stage.position}`,
          ).toBe(true);
        }
      }),
      { numRuns: 30 },
    );
  });

  // Fix: 6162a3e8 (#884)
  it("shows the same options, selection and filter chip across factories whatever each factory calls or numbers the stage", async () => {
    const facets = fc.uniqueArray(
      fc.record({
        // Two factories' own names and positions for one stage key; the names never look like a key.
        names: fc.tuple(word, word).map((names) => names.map((name) => name.toUpperCase())),
        positions: fc.tuple(fc.nat({ max: 5 }), fc.nat({ max: 5 })),
        slug: word,
      }),
      { maxLength: 5, minLength: 2, selector: ({ slug }) => slug },
    );
    await fc.assert(
      fc.asyncProperty(facets, fc.nat(), async (list, choice) => {
        const slug = list[choice % list.length]!.slug;
        const seen = [];
        for (const factory of [0, 1]) {
          cleanup();
          const stageFacets = list.map((stage, index) => ({
            count: 7,
            name: stage.names[factory]!,
            // The second factory runs the first two stages the other way round.
            position: index < 2 ? 10 + Math.abs(index - factory) : stage.positions[factory]!,
            slug: stage.slug,
          }));
          const queryState = { ...defaults, stageSlug: slug };
          render(commandBar({ factoryQuery: "all", queryState, stageFacets }));
          const chips = screen.getByRole("group", { name: "Active filters" });
          seen.push({
            chips: within(chips)
              .getAllByRole("button")
              .map((chip) => chip.textContent),
            options: await optionTexts("Filter by stage key"),
            selected: screen.getByRole("combobox", { name: "Filter by stage key" }).textContent,
          });
        }
        expect(seen[1]).toEqual(seen[0]);
        expect(seen[0]!.selected).toContain(slug);
        for (const { slug: key } of list) expect(seen[0]!.options).toContain(`${key}7`);
      }),
      { numRuns: 25 },
    );
  });
});

describe("sessions command bar layout", () => {
  let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
  beforeAll(async () => {
    styleOf = await createClassStyler();
  });
  const isShown = (element: Element, screen: Screen): boolean =>
    styleOf(element.className, screen).display !== "none";
  /** Supported widths, from a 320px phone up, on both sides of each breakpoint the bar uses. */
  const widths = [20, 24.375, 39.9, 40, 47.9, 48, 63.9, 64, 80, 120];

  // Fix: 3594552e (#423)
  it("lets every row of controls wrap at every width, unless it scrolls on phones or has only buttons beside a search field that shrinks", () => {
    const controls = "button, input";
    const filtered = { query: "deploy", scope: "all", stageSlug: "plan", status: "failed" };
    for (const state of [{}, filtered]) {
      cleanup();
      render(commandBar({ queryState: { ...defaults, ...state } as SessionListQueryState }));
      const bar = screen.getByLabelText("Sessions filters");
      const childrenWithControls = (element: Element) =>
        [...element.children].filter((c) => c.matches(controls) || c.querySelector(controls));
      const rows = [...bar.querySelectorAll("*")].filter(
        (element) => childrenWithControls(element).length > 1,
      );
      // Scopes, the bar itself, the field with its buttons, the selects and, on phones, the chips.
      expect(rows).toHaveLength(state === filtered ? 5 : 4);
      for (const widthRem of widths) {
        const at = { coarsePointer: false, widthRem };
        for (const row of rows) {
          const style = styleOf(row.className, at);
          if (style.display === "none") continue;
          const name = `"${row.className}" at ${widthRem}rem`;
          expect(style.display, name).toMatch(/^(inline-)?flex$/);
          if (style["flex-wrap"] === "wrap") continue;
          if (style["overflow-x"] === "auto") {
            expect(widthRem, `${name} scrolls`).toBeLessThan(40);
            continue;
          }
          const shown = childrenWithControls(row).filter((child) => isShown(child, at));
          const [field, ...rest] = shown;
          expect(field!.contains(searchBox()), `${name} does not wrap`).toBe(true);
          expect(lengthInRem(styleOf(field!.className, at)["min-width"]), name).toBe(0);
          expect(
            rest.map(({ role, tagName }) => role ?? tagName),
            `${name} does not wrap`,
          ).toEqual(rest.map(() => "BUTTON"));
        }
      }
    }
  });

  // Fix: 24fb89b6 (#1189)
  it("gives the status filter's trigger and menu room for the longest status label at every width that shows them", async () => {
    /** Half an em per character is the average advance of the UI's sans-serif text. */
    const textRem = (text: string, style: Record<string, string>) =>
      text.length *
      0.5 *
      Number(/^([\d.]+)px$/.exec(style["font-size"] ?? "")?.[1] ?? 14) *
      (1 / 16);
    render(commandBar());
    const trigger = screen.getByRole("combobox", { name: "Filter by status" });
    const menu = await openPicker("Filter by status");
    const labels = within(menu)
      .getAllByRole("option")
      .map((option) => option.textContent ?? "");
    expect(labels).toHaveLength(SESSION_LIST_STATUS_OPTIONS.length + 1);
    for (const widthRem of widths.filter((width) => width >= 40)) {
      const at = { coarsePointer: false, widthRem };
      const box = styleOf(trigger.className, at);
      // Room beside the label: padding on both sides, the 1rem chevron, its gap and the borders.
      const beside = 2 * lengthInRem(box["padding-inline"])! + lengthInRem(box.gap)! + 1.125;
      // `ui-*` classes are in the components layer, which every utility overrides.
      const popup = styleOf(menu.className.replace(/\bui-\S+/g, ""), at);
      for (const label of labels) {
        expect(
          lengthInRem(box["max-width"])! - beside,
          `trigger room for "${label}" at ${widthRem}rem`,
        ).toBeGreaterThanOrEqual(textRem(label, box));
      }
      // The menu is as wide as its longest option instead of as narrow as the trigger.
      expect(popup.width, `menu width at ${widthRem}rem`).toBe("max-content");
      expect(popup["max-width"]).toMatch(/^min\(24rem,/);
    }
  });
});
