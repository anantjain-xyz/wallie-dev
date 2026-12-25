// @vitest-environment jsdom
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  jsxSites,
  loadStylesheet,
  nestedJsxSites,
  setStates,
  splitTopLevel,
  toPixels,
  type JsxSite,
  type Screen,
  type State,
  type Stylesheet,
} from "./stylesheet.fixtures";

const DESKTOP: Screen = { width: 1280 };
const TOUCH_OR_PHONE: Screen[] = [
  { coarsePointer: true, width: 1280 },
  { coarsePointer: true, width: 390 },
  { width: 767 },
  { width: 320 },
];

/** Shared classes that make an element a control. */
const CONTROL_CLASSES = [
  "settings-anchor",
  "settings-disclosure-summary",
  "ui-bot-row",
  "ui-button",
  "ui-button-danger",
  "ui-button-primary",
  "ui-composer-action",
  "ui-copyable-value",
  "ui-dialog-close",
  "ui-disclosure-summary",
  "ui-factory-nav-link",
  "ui-filter-chip",
  "ui-icon-button",
  "ui-link-action",
  "ui-menu-item",
  "ui-segment",
  "ui-select-item",
  "ui-select-trigger",
  "ui-session-action",
  "ui-shell-nav-link",
  "ui-shell-scope-trigger",
  "ui-toast-action",
  "ui-toast-close",
  "ui-view-tab",
];
/** Classes that react to the pointer but are not something to click. */
const NOT_CONTROLS = {
  "settings-anchor-active": "modifier of settings-anchor",
  "ui-disclosure": "container; the summary inside it is the control",
  "ui-scope-menu": "container of menu items",
  "ui-session-row": "container of a link and its actions",
  "ui-shell-nav-link-active": "modifier of ui-shell-nav-link",
  "ui-sidebar-resize-handle": "dragged, so it shows a resize cursor",
  "ui-viz-col": "chart column",
};
const TEXT_INPUT_TYPES = [
  null,
  "date",
  "datetime-local",
  "email",
  "month",
  "number",
  "password",
  "search",
  "tel",
  "text",
  "time",
  "url",
  "week",
];
const TEXT_SIZES = [
  "",
  "text-xs",
  "text-sm",
  "text-[13px]",
  "text-base",
  "text-lg",
  "text-xl",
  "text-2xl",
  "text-[22px]",
];
/** Ways a field can ask for its own focus ring on top of the shared one. */
const RING_CLASSES = [
  "",
  "ui-input",
  "ui-textarea",
  "outline-none focus-visible:ring-2 focus-visible:ring-accent",
  "border border-border focus-visible:outline-2 focus-visible:outline-offset-2",
];
const NATIVE_CONTROL = /^(?:button|input|select|summary|textarea)$/;

/** The element an app component renders for a control, or null when it is not known. */
function hostTag(tag: string): string | null {
  if (/^[a-z]+$/.test(tag)) return tag;
  if (/Link$|^ButtonAnchor$/.test(tag)) return "a";
  if (/^(?:AlertDialog|Dialog)(?:Action|Cancel|Close|Trigger)$|Button$/.test(tag)) return "button";
  if (/^(?:Dialog|Toast)Primitive\.Close$/.test(tag)) return "button";
  if (tag === "DropdownMenuPrimitive.Item") return "div";
  if (tag === "BenchmarkTrialRefresh") return "button";
  return null;
}

type Control = { element: HTMLElement; where: string };

let sites: JsxSite[];
let styles: Stylesheet;
let controls: Control[];

function mount(tag: string, className: string, attributes: Record<string, string> = {}) {
  const element = document.createElement(tag);
  element.className = className;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.append(element);
  return element;
}

beforeAll(async () => {
  sites = jsxSites();
  styles = await loadStylesheet(
    new Set([
      ...TEXT_SIZES,
      ...RING_CLASSES.flatMap((list) => list.split(" ")),
      ...sites.flatMap((site) => site.classVariants.join(" ").split(/\s+/)),
    ]),
  );
  const seen = new Set<string>();
  controls = [];
  for (const site of sites)
    for (const className of site.classVariants) {
      const classes = className.split(/\s+/);
      const shared = classes.some((name) => CONTROL_CLASSES.includes(name));
      if (!shared && !NATIVE_CONTROL.test(site.tag)) continue;
      // The current view is shown as text in place of its link.
      if (site.tag === "span" && site.attributes.includes("aria-current")) continue;
      const where = `${site.file}:${site.line}`;
      const tag = hostTag(site.tag);
      if (!tag) throw new Error(`Say which element <${site.tag}> renders at ${where}`);
      const type = site.literal("type");
      const element = document.createElement(tag);
      element.className = className;
      if (type) element.setAttribute("type", type);
      if (tag === "a") element.setAttribute("href", "#");
      if (site.attributes.includes("aria-label")) element.setAttribute("aria-label", "Label");
      if (seen.has(element.outerHTML)) continue;
      seen.add(element.outerHTML);
      document.body.append(element);
      controls.push({ element, where });
    }
}, 60_000);

afterEach(() => {
  const kept = new Set<Element>(controls.map(({ element }) => element));
  for (const element of [...document.body.children]) if (!kept.has(element)) element.remove();
  delete document.documentElement.dataset.theme;
});

/** A length in pixels, or 0 for keywords such as `auto`. */
function pixels(element: Element, prop: string, screen: Screen): number {
  const value = styles.value(element, prop, screen);
  return value && /\d/.test(value) ? toPixels(value, screen, { fontSize: 16, percentOf: 0 }) : 0;
}

const isTextEntry = (element: Element) =>
  element.matches("textarea, [contenteditable], [role=textbox]") ||
  (element.matches("input") && TEXT_INPUT_TYPES.includes(element.getAttribute("type")));

type Color = [red: number, green: number, blue: number, alpha: number];

/** Reads a colour; `text` is what `currentcolor` stands for. */
function parseColor(value: string, text?: Color): Color {
  if (text && /^currentcolor$/i.test(value)) return text;
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const channels = (hex.length === 3 ? [...hex].map((digit) => digit + digit) : null) ?? [
      hex.slice(0, 2),
      hex.slice(2, 4),
      hex.slice(4),
    ];
    const [red, green, blue] = channels.map((channel) => Number.parseInt(channel, 16));
    return [red!, green!, blue!, 1];
  }
  const rgb = value.match(/^rgba?\(([^)]+)\)$/)?.[1]?.split(/[\s,/]+/);
  if (rgb) return [Number(rgb[0]), Number(rgb[1]), Number(rgb[2]), Number(rgb[3] ?? 1)];
  if (value === "transparent") return [0, 0, 0, 0];
  const mix = value.match(/^color-mix\(in \w+, (.+?) ([\d.]+)%, (.+)\)$/);
  if (!mix) throw new Error(`Not a colour: ${value}`);
  const [first, second, share] = [
    parseColor(mix[1]!, text),
    parseColor(mix[3]!, text),
    Number(mix[2]) / 100,
  ];
  const alpha = first[3] * share + second[3] * (1 - share);
  const channel = (index: 0 | 1 | 2) =>
    alpha && (first[index] * first[3] * share + second[index] * second[3] * (1 - share)) / alpha;
  return [channel(0), channel(1), channel(2), alpha];
}

function over(top: Color, bottom: Color): Color {
  const channel = (index: 0 | 1 | 2) => top[index] * top[3] + bottom[index] * (1 - top[3]);
  return [channel(0), channel(1), channel(2), 1];
}

/** WCAG 2.2 contrast of a colour painted on an opaque one. */
function contrast(foreground: Color, background: Color): number {
  const luminance = (color: Color) => {
    const [red, green, blue] = color
      .slice(0, 3)
      .map((channel) => channel / 255)
      .map((channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
      );
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [first, second] = [luminance(over(foreground, background)), luminance(background)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function token(name: string): Color {
  return parseColor(styles.substitute(`var(--${name})`, document.documentElement, DESKTOP));
}

const THEMES = ["light", "dark"] as const;
const FILLS = [
  "surface-canvas",
  "surface-sheet",
  "surface-overlay",
  "control-hover",
  "control-muted",
];

/** Text colours not held to 4.5:1 in one file, and why. */
const CONTRAST_EXCEPTIONS = [
  {
    file: "components/app-shell/workspace-factory-picker.tsx",
    text: "var(--border-strong)",
    why: "decorative slash, hidden from assistive technology",
  },
  {
    file: "features/settings/workspace-avatar-section.tsx",
    text: "var(--surface-canvas)",
    why: "sits on a scrim over a photo",
  },
];

/** The series colours that the style attribute puts behind the text in one file. */
const SERIES_TEXT = "components/insights/marks.tsx";
const seriesFills = (text: string, theme: (typeof THEMES)[number]) => {
  const others = ["viz-2", "viz-3", "viz-4", "viz-5", "viz-6", "viz-bad", "viz-good", "viz-warn"];
  if (text === "var(--color-white)") return ["viz-1"];
  return text === "var(--color-black)" && [...others, ...(theme === "dark" ? ["viz-1"] : [])];
};

type Paint = { control: string; halos: string[]; outline: string | null };

/** What an element paints around and on its edge. */
function edgePaint(element: Element, screen: Screen): Paint {
  const part = (name: "color" | "style" | "width") => {
    const found = styles.winner(element, ["outline", `outline-${name}`], screen);
    if (!found) return null;
    const value = styles.substitute(found.value, element, screen);
    if (found.prop !== "outline" || value === "none") return value;
    const [width, style, ...color] = splitTopLevel(value, /\s/);
    return { color: color.join(" "), style: style!, width: width! }[name];
  };
  const style = part("style");
  const outlined = style !== null && style !== "none" && !/^0(?:px)?$/.test(part("width") ?? "");
  const shadows = splitTopLevel(styles.value(element, "box-shadow", screen) ?? "none", /,/).filter(
    (layer) => !/^none$|#0000$|transparent$/.test(layer),
  );
  return {
    control: [
      styles.value(element, ["border-color", "border"], screen),
      ...shadows.filter((layer) => layer.startsWith("inset")),
    ].join(" | "),
    halos: shadows.filter((layer) => !layer.startsWith("inset")),
    outline: outlined ? part("color") : null,
  };
}

/** The marks that keyboard focus on `target` adds to it, its frame or its children. */
function focusMarks(target: Element, screen: Screen): { color: string; kind: string }[] {
  const tree = [target, ...target.querySelectorAll("*")];
  if (target.parentElement && target.parentElement !== document.body)
    tree.push(target.parentElement);
  const paint = (states: State[]) => {
    setStates(target, states);
    return tree.map((element) => edgePaint(element, screen));
  };
  const resting = paint([]);
  const focused = paint(["focus-visible"]);
  setStates(target, []);
  return focused.flatMap((after, index) => {
    const before = resting[index]!;
    const marks: { color: string; kind: string }[] = [];
    if (after.outline !== null && after.outline !== before.outline)
      marks.push({ color: after.outline, kind: "outline" });
    for (const halo of after.halos)
      if (!before.halos.includes(halo))
        marks.push({ color: splitTopLevel(halo, /\s/).at(-1)!, kind: "halo" });
    if (after.control !== before.control && after.control.includes("inset"))
      marks.push({ color: splitTopLevel(after.control, /\s/).at(-1)!, kind: "on control" });
    return marks;
  });
}

describe("globals.css control invariants", () => {
  it("lists every shared class that reacts to the pointer as a control or says why not", () => {
    const reacting = new Set(
      styles.rules
        .filter(({ selector }) => /(?<!\\):(?:active|hover)|\[data-highlighted\]/.test(selector))
        .flatMap(({ selector }) => {
          // Only the compound that carries the state, not what the state changes inside it.
          const compound = selector.match(
            /[^\s>+~]*(?:(?<!\\):(?:active|hover)|\[data-highlighted\])/,
          )![0];
          return [...compound.matchAll(/\.((?:ui|settings)-[\w-]+)/g)].map((match) => match[1]!);
        }),
    );
    expect(
      [...reacting].filter((name) => !CONTROL_CLASSES.includes(name) && !(name in NOT_CONTROLS)),
    ).toEqual([]);
  });

  // Fix: 862ec848 (#15)
  // Fix: 6485a2ed (#452)
  it.each(CONTROL_CLASSES)("shows a pointer on every enabled .%s the app renders", (name) => {
    const rendered = controls.filter(
      ({ element }) =>
        element.classList.contains(name) && !/cursor-(?:progress|wait)/.test(element.className),
    );
    expect(rendered.length).toBeGreaterThan(0);
    const wrong = rendered.flatMap(({ element, where }) =>
      [DESKTOP, ...TOUCH_OR_PHONE].flatMap((screen) => {
        // Browsers give links a pointer; every other element starts with the default arrow.
        const initial = element.tagName === "A" ? "pointer" : "default";
        const cursor = styles.value(element, "cursor", screen) ?? initial;
        return cursor === "pointer" ? [] : [`${where} <${element.localName}> cursor: ${cursor}`];
      }),
    );
    expect(wrong, wrong.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: 6c6b7883 (#242)
  it("keeps every shared and native control, checkboxes and radios apart, at least 44px tall to touch and on phone widths", () => {
    const short = controls
      .filter(({ element }) => !/^(?:checkbox|hidden|radio)$/.test(element.getAttribute("type")!))
      .flatMap(({ element, where }) =>
        TOUCH_OR_PHONE.flatMap((screen) => {
          const height = Math.max(
            pixels(element, "min-height", screen),
            pixels(element, "height", screen),
          );
          return height >= 44 ? [] : [`${where} ${height}px at ${JSON.stringify(screen)}`];
        }),
      );
    expect(short, short.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: 6c6b7883 (#242)
  it("keeps every icon button and labelled button at least 44px wide to touch and on phone widths", () => {
    const icons = [
      ...controls.filter(({ element }) =>
        element.matches(".ui-icon-button, button[aria-label], a[aria-label]"),
      ),
      { element: mount("button", "ui-icon-button"), where: "an icon button named by hidden text" },
    ];
    const narrow = icons.flatMap(({ element, where }) =>
      TOUCH_OR_PHONE.flatMap((screen) => {
        const width = Math.max(
          pixels(element, "min-width", screen),
          pixels(element, "width", screen),
        );
        return width >= 44 ? [] : [`${where} ${width}px at ${JSON.stringify(screen)}`];
      }),
    );
    expect(icons.length).toBeGreaterThan(10);
    expect(narrow, narrow.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: 6c6b7883 (#242)
  it("keeps every icon button and overlay close button at least 32px square with a mouse", () => {
    const small = controls
      .filter(({ element }) =>
        element.matches(".ui-icon-button, .ui-dialog-close, .ui-toast-close"),
      )
      .flatMap(({ element, where }) =>
        (["height", "width"] as const).flatMap((axis) => {
          const size = Math.max(
            pixels(element, axis, DESKTOP),
            pixels(element, `min-${axis}`, DESKTOP),
          );
          return size >= 32 ? [] : [`${where} ${axis} ${size}px`];
        }),
      );
    expect(small, small.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: 7bad3bff (#1067)
  it("renders every text field at 16px or more to touch and on phone widths, whatever size it asks for", () => {
    const fields = controls.filter(
      ({ element }) => isTextEntry(element) || element.matches("select"),
    );
    const classLists = [...new Set(fields.map(({ element }) => element.className))];
    const smallest = (element: Element) =>
      Math.min(...TOUCH_OR_PHONE.map((screen) => pixels(element, "font-size", screen)));

    expect(
      fields
        .filter(({ element }) => smallest(element) < 16)
        .map(({ element, where }) => `${where} ${smallest(element)}px`),
    ).toEqual([]);
    fc.assert(
      fc.property(
        fc.constantFrom("input", "select", "textarea"),
        fc.constantFrom(...TEXT_INPUT_TYPES),
        fc.constantFrom(...classLists.filter((list) => !/text-(?:\[2|lg|x|2x|sm|\[1)/.test(list))),
        fc.constantFrom(...TEXT_SIZES),
        (tag, type, classList, size) => {
          const element = mount(
            tag,
            `${classList} ${size}`,
            tag === "input" && type ? { type } : {},
          );
          expect(smallest(element)).toBeGreaterThanOrEqual(16);
          element.remove();
        },
      ),
      { includeErrorInReport: true, numRuns: 100 },
    );
  });

  // Fix: 6c6b7883 (#242)
  it.each(THEMES)(
    "keeps every %s theme text colour at 4.5:1 on every surface and every fill it is paired with",
    (theme) => {
      document.documentElement.dataset.theme = theme;
      const failures: string[] = [];
      const check = (text: Color, fill: Color, where: string) => {
        const ratio = contrast(text, fill);
        if (ratio < 4.5) failures.push(`${where} ${ratio.toFixed(2)}:1`);
      };

      const texts = ["foreground", "muted", "accent", "danger", "success", "warning"];
      for (const text of texts)
        for (const fill of FILLS) check(token(text), token(fill), `${text} on ${fill}`);

      // Colours a shared class or a class list in the app sets on its text or behind it.
      const shared = styles.rules.flatMap(({ selector }) =>
        [...selector.matchAll(/\.((?:ui|settings)-[\w-]+)/g)].map((match) => match[1]!),
      );
      const lists = new Map<string, string>(shared.map((name) => [name, "globals.css"]));
      // The copied glass kit writes text only in its GlassCard, which the app renders nowhere.
      expect(sites.filter(({ tag }) => /\bGlassCard$/.test(tag))).toEqual([]);
      for (const site of sites.filter(({ file }) => !file.startsWith("components/liquid-glass/")))
        for (const list of site.classVariants)
          if (/(?:^|[\s:])(?:bg|text)-/.test(list)) lists.set(list, `${site.file}:${site.line}`);
      const element = mount("div", "");
      const checked = new Set<string>();
      for (const [list, where] of lists) {
        element.className = list;
        for (const states of [[], ["hover"]] satisfies State[][]) {
          setStates(element, states);
          const text = styles.winner(element, "color", DESKTOP)?.value;
          const fill = styles.winner(element, ["background", "background-color"], DESKTOP)?.value;
          const pair = `${text} on ${fill}`;
          // Without a colour of its own the text inherits one, and is checked where that is set.
          if (!text || /^(?:currentcolor|inherit)$/i.test(text) || checked.has(pair)) continue;
          if (
            CONTRAST_EXCEPTIONS.some((known) => where.startsWith(known.file) && text === known.text)
          )
            continue;
          checked.add(pair);
          const color = parseColor(styles.substitute(text, element, DESKTOP));
          const own = fill && parseColor(styles.substitute(fill, element, DESKTOP), color);
          if (own && own[3] > 0)
            check(color, over(own, token("surface-sheet")), `${where} ${pair}`);
          // Text without a fill can sit on any surface.
          else
            for (const name of (where.startsWith(SERIES_TEXT) && seriesFills(text, theme)) || FILLS)
              check(color, token(name), `${where} ${text} on ${name}`);
        }
      }
      expect(checked.size).toBeGreaterThan(20);
      expect(failures, failures.slice(0, 5).join("\n")).toEqual([]);
    },
  );

  const FRAMED_FIELDS = [
    '<div class="ui-composer"><textarea></textarea></div>',
    '<div class="ui-prefixed-field"><input class="border-0 outline-none" type="text"></div>',
  ];
  const ROLES = ["button", "combobox", "menuitem", "option", "textbox"];

  function focusTargets(): Control[] {
    const target = (html: string, selector: string) => {
      const holder = document.createElement("div");
      holder.innerHTML = html;
      const root = holder.firstElementChild!;
      document.body.append(root);
      const element = root.matches(selector) ? root : root.querySelector(selector)!;
      return { element: element as HTMLElement, where: html };
    };
    return [
      ...controls.filter(
        ({ element }) =>
          element.getAttribute("type") !== "hidden" &&
          !element.matches("label, span, .ui-view-tab"),
      ),
      ...FRAMED_FIELDS.map((html) => target(html, "input, textarea")),
      ...ROLES.map((role) => target(`<div role="${role}" tabindex="0"></div>`, "[role]")),
      target('<div role="region" tabindex="0"></div>', "[role]"),
      target('<div contenteditable="true"></div>', "[contenteditable]"),
      target('<a class="ui-view-tab" href="#"><span class="ui-view-tab-pill"></span></a>', "a"),
    ];
  }

  // Fix: 6c6b7883 (#242)
  it.each(THEMES)(
    "gives every focusable control in the %s theme a focus mark of 3:1 or more on every surface",
    (theme) => {
      document.documentElement.dataset.theme = theme;
      const faint: string[] = [];
      const fills = FILLS.map((name) => ({ color: token(name), name }));
      const checked = new Map<string, string[]>();
      for (const { element, where } of focusTargets()) {
        const colors = focusMarks(element, DESKTOP).map(({ color }) => color);
        const key = colors.join();
        if (!checked.has(key))
          checked.set(
            key,
            fills
              .filter(
                ({ color: fill }) =>
                  !colors.some((color) => contrast(parseColor(color), fill) >= 3),
              )
              .map(({ name }) => name),
          );
        for (const name of checked.get(key)!) faint.push(`${where} marks [${key}] on ${name}`);
      }
      expect(faint, faint.slice(0, 5).join("\n")).toEqual([]);
    },
  );

  // Fix: 9329dcfe (#450)
  it("draws exactly one focus mark on every text field, and an outline in forced colors", () => {
    const generated = RING_CLASSES.flatMap((className) => [
      ...TEXT_INPUT_TYPES.map((type) => ({
        element: mount("input", className, type ? { type } : {}),
        where: `<input type=${type} class="${className}">`,
      })),
      { element: mount("textarea", className), where: `<textarea class="${className}">` },
    ]);
    const fields = [...focusTargets(), ...generated].filter(({ element }) => isTextEntry(element));
    const wrong = fields.flatMap(({ element, where }) => {
      const normal = focusMarks(element, DESKTOP).map(({ kind }) => kind);
      const forced = focusMarks(element, { ...DESKTOP, forcedColors: true }).map(
        ({ kind }) => kind,
      );
      return [
        ...(normal.length === 1 ? [] : [`${where} draws [${normal.join(", ")}]`]),
        ...(forced.join() === "outline" ? [] : [`${where} forced colors [${forced.join(", ")}]`]),
      ];
    });
    expect(fields.length).toBeGreaterThan(80);
    expect(wrong, wrong.slice(0, 5).join("\n")).toEqual([]);
  });

  // Fix: d54cc9d3 (#1315)
  it("never lets the touch height of a plain button make the sentence it stands in taller than a line of text", () => {
    const inline = nestedJsxSites().filter(({ classVariants, parent, tag }) => {
      // Buttons with a shared class or a height of their own are not part of the text.
      const own = classVariants.every((list) => /\bui-|(?:^|\s)min-h-/.test(list));
      return tag === "button" && parent?.tag === "p" && !own;
    });
    expect(inline.length).toBeGreaterThan(2);
    for (const { classVariants, file, line } of inline)
      for (const list of classVariants)
        for (const screen of TOUCH_OR_PHONE) {
          const button = mount("button", list);
          const margin = pixels(button, "margin-block", screen);
          expect(
            pixels(button, "min-height", screen) + 2 * margin,
            `${file}:${line} at ${screen.width}px`,
          ).toBeLessThanOrEqual(20);
        }
  });
});
