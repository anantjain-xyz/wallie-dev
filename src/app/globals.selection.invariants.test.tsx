// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { SessionReviewSession } from "@/features/sessions/detail/data";
import { buildStageTimeline, StageTimeline } from "@/features/sessions/detail/stage-timeline";

import {
  conditionApplies,
  jsxSites,
  loadStylesheet,
  setStates,
  sourceFiles,
  sourceRoot,
  splitTopLevel,
  toPixels,
  type Rule,
  type Screen,
  type State,
  type Stylesheet,
} from "./stylesheet.fixtures";

const DESKTOP: Screen = { width: 1280 };
const FORCED: Screen = { forcedColors: true, width: 1280 };

type ClassList = { list: string; where: string };

let styles: Stylesheet;
let classLists: ClassList[];
let literals: ClassList[];

beforeAll(async () => {
  classLists = jsxSites().flatMap((site) =>
    site.classVariants.map((list) => ({ list, where: `${site.file}:${site.line}` })),
  );
  // Class strings kept in constants and helpers reach an element through a prop or a call.
  literals = sourceFiles(/\.tsx?$/).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/"([^"\n]+)"|`([^`]+)`/g)].map((match) => ({
      list: match[1] ?? match[2]!,
      where: relative(sourceRoot, path),
    })),
  );
  const modules = sourceFiles(/\.module\.css$/).map((path) => readFileSync(path, "utf8"));
  styles = await loadStylesheet(
    new Set(classLists.flatMap(({ list }) => list.split(/\s+/))),
    modules.join("\n"),
  );
}, 60_000);

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  delete document.documentElement.dataset.reducedMotion;
  document.documentElement.removeAttribute("style");
});

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
}

const SIDES = {
  bottom: ["block", "block-end"],
  left: ["inline", "inline-start"],
  right: ["inline", "inline-end"],
  top: ["block", "block-start"],
} as const;
const CORNERS = [
  ["top", "left", "start-start"],
  ["top", "right", "start-end"],
  ["bottom", "left", "end-start"],
  ["bottom", "right", "end-end"],
] as const;

/** The look's light on a panel's upper edge, and its shade in a field's: neutral and 1px deep. */
function lightsUpperEdge(layer: string): boolean {
  const color = layer.match(/^inset 0 1px (?:0|2px) rgba\((\d+), (\d+), (\d+), [\d.]+\)$/);
  const channels = color?.slice(1).map(Number);
  return channels !== undefined && Math.max(...channels) - Math.min(...channels) <= 4;
}

/** Rounded corners where a side has a border or inset shadow unlike that of the side it meets. */
function bentCorners(element: Element): string[] {
  const rounded = CORNERS.filter(([block, inline, logical]) => {
    const radius = styles.value(
      element,
      ["border-radius", `border-${block}-${inline}-radius`, `border-${logical}-radius`],
      DESKTOP,
    );
    return radius && !/^0(?:px)?$/.test(radius);
  });
  if (rounded.length === 0) return [];
  // An inset shadow moved along one axis draws a stripe on the sides it moves away from.
  const stripes = splitTopLevel(styles.value(element, "box-shadow", DESKTOP) ?? "none", /,/)
    .filter((layer) => layer.startsWith("inset ") && !lightsUpperEdge(layer))
    .map((layer) => {
      const [x, y] = layer.split(" ").slice(1).map(Number.parseFloat);
      return {
        block: y! > 0 ? "top" : y! < 0 && "bottom",
        inline: x! > 0 ? "left" : x! < 0 && "right",
      };
    });
  const side = (name: keyof typeof SIDES) => {
    const props = (part: string) =>
      ["", `-${name}`, ...SIDES[name].map((logical) => `-${logical}`)].flatMap((infix) => [
        `border${infix}`,
        `border${infix}-${part}`,
      ]);
    const longhand = (part: "color" | "width") => {
      const found = styles.winner(element, props(part), DESKTOP);
      if (!found) return "0";
      const value = styles.substitute(found.value, element, DESKTOP);
      if (found.prop.endsWith(part)) return value;
      return part === "width" ? value.split(" ")[0]! : value.split(" ").slice(2).join(" ");
    };
    const width = toPixels(longhand("width"), DESKTOP);
    const shadow = stripes.some(({ block, inline }) => block === name || inline === name);
    const color = width === 0 ? "transparent" : longhand("color");
    return `${color === "transparent" ? "none" : `${width}px ${color}`}${shadow ? " + shadow" : ""}`;
  };
  const sides = {
    bottom: side("bottom"),
    left: side("left"),
    right: side("right"),
    top: side("top"),
  };
  return rounded.flatMap(([block, inline]) => {
    const [first, second] = [sides[block], sides[inline]];
    return first === second ? [] : [`${block} ${first} / ${inline} ${second}`];
  });
}

/** Class lists whose sides differ at a rounded corner, and why. */
const BENT_ON_PURPOSE = {
  "animate-spin": "a loading spinner is a circle with a gap",
};

/** The states of a box that can restyle its border: at rest, selected, and pointed at with focus. */
const FOCUSED = {};
const BOX_STATES: Record<string, string>[] = [
  {},
  { "aria-current": "page", "aria-pressed": "true", "aria-selected": "true" },
  FOCUSED,
];

/** The rings a control and its children draw. Forced colors keeps these and drops fills. */
function outlines(control: Element, states: State[] = []): string {
  setStates(control, states);
  const drawn = [control, ...control.querySelectorAll("*")].map((element) => {
    const part = (name: string) => {
      const found = styles.winner(element, ["outline", `outline-${name}`], FORCED);
      return found && styles.substitute(found.value, element, FORCED);
    };
    const [style, width, color] = [part("style"), part("width"), part("color")];
    const none = !style || !width || /^none$/.test(style) || /^(?:0|0px|none)$/.test(width);
    if (!none) return `${width} ${color} at ${styles.value(element, "outline-offset", FORCED)}`;
    // Forced colors repaints every other border colour, so only this one tells controls apart.
    const border = styles.value(element, ["border", "border-color", "border-width"], FORCED);
    return border && /^[1-9]\S* solid Highlight$/.test(border) ? `border ${border}` : "";
  });
  setStates(control, []);
  return drawn.filter(Boolean).join(" + ");
}

const SELECTED_SHARED = [
  { off: "", on: 'aria-current="page"', tag: "a", type: "ui-shell-nav-link" },
  { off: "", on: 'aria-current="page"', tag: "a", type: "ui-factory-nav-link" },
  { off: "", on: 'aria-current="location"', tag: "a", type: "ui-factory-nav-link" },
  { off: "", on: 'aria-current="page"', tag: "a", type: "ui-segment" },
  { off: "", on: 'aria-pressed="true"', tag: "button", type: "ui-segment" },
  { off: "", on: 'aria-selected="true"', tag: "button", type: "ui-segment" },
  { off: "", on: 'aria-current="page"', tag: "a", type: "ui-view-tab" },
  { off: "", on: "", tag: "button", type: "ui-filter-chip" },
  { off: "", on: 'aria-current="location"', tag: "a", type: "settings-anchor" },
];
/** Selected styles in globals.css that are not one of the controls above. */
const OTHER_SELECTED = {
  "ui-bot-row": "always rendered with ui-shell-nav-link",
  "ui-menu-item": "only in a scope menu, whose selected item also has a check mark",
  "ui-shell-nav-link-active": "always rendered with aria-current=page",
};
/** Class strings with a pressed or current style but no ring in forced colors. */
const NO_FORCED_COLORS_RING = {
  "features/wallie/artifact-evidence-inspector.tsx": "the pressed button also shows a check mark",
  "features/wallie/browser-video-evidence.tsx": "known gap: weight only",
};
/** Elements that style their selected state in a condition but draw no ring in forced colors. */
const NO_CONDITIONAL_RING = {
  "components/insights/lists.tsx <li>": "a reached step has a check mark",
  "components/ui/select.tsx <div>": "the chosen option has a check mark",
  "features/bots/bot-create-panel.tsx <button>": "known gap: border colour and fill only",
  "features/bots/bot-look-picker.tsx <button>": "a colour swatch keeps its outline",
  "features/bots/bot-model-picker.tsx <button>": "known gap: border colour and fill only",
  "features/factories/factory-overview-rows.tsx <li>": "not a choice: marks the reader's factory",
  "features/factory-benchmarks/suite-curation-form.tsx <Button>": "known gap: fill only",
  "features/factory-content/context-page-view.tsx <li>": "not a choice: marks the linked row",
  "features/factory-definition/revision-history.tsx <button>": "known gap: fill only",
  "features/sessions/detail/artifact-table-of-contents.tsx <a>": "known gap: border colour only",
};

const SELECTED_VARIANT =
  /aria-(?:(pressed|selected)|\[(current=[a-z]+)\]):|data-\[(selected=true)\]:/;

const PAGES = [
  (control: string) => control,
  (control: string) => `<header data-shell-header>${control}</header>`,
  (control: string) => `<aside data-shell-rail><div>${control}</div></aside>`,
  (control: string) => `<div class="ui-nav-sheet-content">${control}</div>`,
];

type Selectable = { selected: string; unselected: string; where: string };

/** Every shared control and class string that can be selected, off and on, in every shell region. */
function selectables(): Selectable[] {
  const shared = SELECTED_SHARED.flatMap(({ off, on, tag, type }) => {
    const child = (selected: boolean) => {
      // Every segment renders this pill while it is the chosen one, and only then.
      const highlight = selected ? '<span data-glass-highlight=""></span>' : "";
      if (type === "ui-segment") return `${highlight}Item`;
      if (type === "ui-view-tab") return `<span class="ui-view-tab-pill">${highlight}Tab</span>`;
      return "Item";
    };
    const active = /^(?:settings-anchor|ui-filter-chip)$/.test(type)
      ? `${type} ${type}-active`
      : type;
    return PAGES.map((page) => ({
      selected: page(`<${tag} data-item class="${active}" ${on}>${child(true)}</${tag}>`),
      unselected: page(`<${tag} data-item class="${type}" ${off}>${child(false)}</${tag}>`),
      where: `globals.css .${type}`,
    }));
  });
  const local = literals.flatMap(({ list, where }) => {
    const variant = list.match(SELECTED_VARIANT);
    if (!variant || where in NO_FORCED_COLORS_RING) return [];
    const [name, value = "true"] = variant.slice(1).find(Boolean)!.split("=");
    const attribute = variant[3] ? `data-${name}` : `aria-${name}`;
    const control = (on: string) => `<button data-item class="${list}" ${on}>Item</button>`;
    return [{ selected: control(`${attribute}="${value}"`), unselected: control(""), where }];
  });
  return [...shared, ...local];
}

function sessionWithStages(count: number): SessionReviewSession {
  const stages = Array.from({ length: count }, (_, position) => ({
    description: "",
    id: `stage-${position}`,
    name: `Stage ${position}`,
    position,
    slug: `stage-${position}`,
  }));
  return {
    archivedAt: null,
    artifacts: [],
    attachments: [],
    createdAt: "2026-06-07T10:00:00.000Z",
    currentArtifactVersion: 1,
    currentStageId: "stage-1",
    currentStageSlug: "stage-1",
    id: "session-1",
    linearIssueId: null,
    linearIssueUrl: null,
    number: 1,
    phaseCompletions: [{ completedAt: "2026-06-07T11:00:00.000Z", stageSlug: "stage-0" }],
    phaseStatus: "awaiting_review",
    pipeline: { stages },
    promptMd: "",
    pullRequests: [],
    title: "Session",
    updatedAt: "2026-06-07T12:00:00.000Z",
  };
}

/** The stage buttons of a timeline with one stage selected. */
function stageButtons(selected: number, archived: boolean): HTMLButtonElement[] {
  cleanup();
  const timeline = buildStageTimeline(sessionWithStages(4));
  const { container } = render(
    <StageTimeline
      archived={archived}
      onSelect={() => {}}
      selectedStageSlug={`stage-${selected}`}
      timeline={timeline}
    />,
  );
  return [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
}

describe("globals.css selection, border and motion invariants", () => {
  // Fix: a18822a7 (#1027)
  it("never stripes one side of a box, by border or inset shadow, where it meets a rounded corner, the look's neutral 1px light along an upper edge apart", () => {
    const shared = new Set(
      styles.rules.flatMap(({ selector }) =>
        [...selector.matchAll(/\.((?:ui|settings)-[\w-]+)/g)].map((match) => match[1]!),
      ),
    );
    const candidates: ClassList[] = [
      ...[...shared].map((list) => ({ list, where: "globals.css" })),
      ...classLists,
      ...literals.filter(({ list }) => /\brounded-/.test(list) && /\bborder-/.test(list)),
    ];
    // A corner whose shared token is set back to zero must not hide a stripe.
    for (const token of ["content", "control", "overlay", "panel"].map(
      (name) => `--${name}-radius`,
    ))
      document.documentElement.style.setProperty(token, "6px");
    const seen = new Set<string>();
    const bent: string[] = [];
    for (const { list, where } of candidates) {
      // Without a shared class, only `rounded-*` rounds a box and only these two stripe it.
      const own = /(?:^|\s)(?:ui|settings)-/.test(list) || where === "globals.css";
      if (seen.has(list) || !(own || (/rounded/.test(list) && /border|inset/.test(list)))) continue;
      seen.add(list);
      if (Object.keys(BENT_ON_PURPOSE).some((classes) => list.includes(classes))) continue;
      const box = document.createElement("a");
      box.className = list;
      for (const page of where === "globals.css" ? PAGES : PAGES.slice(0, 1)) {
        mount(page("<i data-slot></i>"))
          .ownerDocument.querySelector("[data-slot]")!
          .replaceWith(box);
        for (const attributes of BOX_STATES) {
          if (!own && attributes !== BOX_STATES[0] && !/aria-|focus|hover:/.test(list)) continue;
          for (const name of ["aria-current", "aria-pressed", "aria-selected"])
            box.toggleAttribute(name, false);
          for (const [name, value] of Object.entries(attributes)) box.setAttribute(name, value);
          setStates(box, attributes === FOCUSED ? ["focus-visible", "hover"] : []);
          for (const corner of bentCorners(box)) bent.push(`${where} "${list}" ${corner}`);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(500);
    expect(bent, bent.slice(0, 5).join("\n")).toEqual([]);
  }, 30_000);

  it("knows every shared class that marks a selected item", () => {
    const marked = styles.rules
      .flatMap(({ selector }) => splitTopLevel(selector, /[\s>+~]/))
      .filter((part) =>
        /\[aria-(?:current|checked|pressed|selected)=|\.[\w-]+-active(?![\w-])/.test(part),
      )
      .flatMap((part) => part.match(/(?<=\.)(?:ui|settings)-[\w-]+/)?.[0] ?? []);
    const known = [
      ...SELECTED_SHARED.map(({ type }) => type),
      "settings-anchor-active",
      "ui-filter-chip-active",
      ...Object.keys(OTHER_SELECTED),
    ];
    expect(marked.filter((name) => !known.includes(name))).toEqual([]);
  });

  // Fix: a18822a7 (#1027)
  it("rings every shared selected control and every selected-state variant, named exceptions apart, in forced colors", () => {
    const items = selectables();
    const invisible = items.flatMap(({ selected, unselected, where }) => {
      const ring = (html: string) =>
        outlines(mount(html).parentElement!.querySelector("[data-item]")!);
      const [on, off] = [ring(selected), ring(unselected)];
      return on.includes("Highlight") && off === "" ? [] : [`${where}: "${on}" beside "${off}"`];
    });
    expect(items.length).toBeGreaterThan(SELECTED_SHARED.length * PAGES.length);
    expect(invisible, invisible.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: a18822a7 (#1027)
  it("rings every element whose classes depend on whether it is the selected one, named exceptions apart, in forced colors", () => {
    const states = /^aria-(?:checked|current|pressed|selected)$/;
    const sites = jsxSites().filter(
      ({ attributes, classVariants, file }) =>
        classVariants.length > 1 &&
        attributes.some((name) => states.test(name)) &&
        !/-showcase\.tsx$/.test(file),
    );
    const plain = sites.filter(({ attributes, classVariants, expression }) => {
      const attribute = attributes.find((name) => states.test(name))!;
      const value = expression(attribute)!.match(/"(\w+)"/)?.[1] ?? "true";
      return !classVariants.some((list) =>
        outlines(mount(`<button class="${list}" ${attribute}="${value}">Item</button>`)).includes(
          "Highlight",
        ),
      );
    });
    expect(sites.length).toBeGreaterThan(Object.keys(NO_CONDITIONAL_RING).length + 5);
    expect(plain.map(({ file, tag }) => `${file} <${tag}>`).sort()).toEqual(
      Object.keys(NO_CONDITIONAL_RING),
    );
  });

  // Fix: a18822a7 (#1027)
  it.each([false, true])(
    "rings only the selected stage of a timeline in forced colors (archived: %s)",
    (archived) => {
      for (const selected of [0, 1, 2, 3])
        expect(
          stageButtons(selected, archived).map((button) => outlines(button).includes("Highlight")),
        ).toEqual([0, 1, 2, 3].map((position) => position === selected));
    },
  );

  // Fix: 4ddb879b (#1028)
  it("gives focus on every selected control that has a ring its own ring in forced colors", () => {
    const same = selectables().flatMap(({ selected, where }) => {
      const item = mount(selected).parentElement!.querySelector("[data-item]")!;
      const [resting, focused] = [outlines(item), outlines(item, ["focus-visible"])];
      return focused && focused !== resting ? [] : [`${where} looks like "${resting}" either way`];
    });
    for (const selected of [0, 1, 2, 3]) {
      const button = stageButtons(selected, false)[selected]!;
      expect(outlines(button, ["focus-visible"])).not.toBe(outlines(button));
    }
    expect(same, same.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: de72c359
  it("shortens every animation and transition in every stylesheet to an instant for reduced motion", () => {
    const root = document.documentElement;
    const universal = styles.rules.filter(({ selector }) => /^(?:\S+ )?\*$/.test(selector));
    const guards = (rule: Rule, screen: Screen, prop: string) =>
      universal.flatMap((guard) => {
        const subject = guard.selector.replace(/\s*\*$/, "");
        const applies =
          guard.pseudo === rule.pseudo &&
          guard.conditions.every((condition) => conditionApplies(condition, screen)) &&
          (!subject || root.matches(subject));
        return applies ? guard.declarations.filter((entry) => entry.prop === prop) : [];
      });
    const milliseconds = (value: string) =>
      Math.max(
        ...[...value.matchAll(/(?<![\w-])([\d.]+)(m?s)\b/g)].map(
          ([, amount, unit]) => Number(amount) * (unit === "s" ? 1000 : 1),
        ),
        0,
      );

    const moving: string[] = [];
    let checked = 0;
    for (const preference of ["system", "app"] as const) {
      if (preference === "app") root.dataset.reducedMotion = "reduce";
      const screen: Screen = { ...DESKTOP, reducedMotion: preference === "system" };
      for (const rule of styles.rules) {
        if (!rule.conditions.every((condition) => conditionApplies(condition, screen))) continue;
        for (const { important, prop, value } of rule.declarations) {
          const kind = prop.match(/^(animation|transition)(?:-duration)?$/)?.[1];
          if (!kind || !milliseconds(styles.substitute(value, root, screen))) continue;
          if (universal.includes(rule)) continue;
          checked += 1;
          // An important rule on every element beats any rule that is not important.
          const wins = guards(rule, screen, `${kind}-duration`).filter((guard) => guard.important);
          const duration = important ? undefined : wins.at(-1)?.value;
          if (duration === undefined || milliseconds(duration) > 1)
            moving.push(`${preference}: ${rule.selector}${rule.pseudo} { ${prop}: ${value} }`);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(moving, moving.slice(0, 5).join("\n")).toEqual([]);
  });
});
