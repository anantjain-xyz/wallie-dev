import { readFileSync } from "node:fs";

import { act, cleanup, configure, fireEvent, render, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { expect as valueExpect, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { createClassStyler, type Styles } from "@/components/ui/compiled-classes.fixtures";

/*
 * Runs a Playwright spec's own code against the real fixture page in jsdom. It models roles,
 * text, attributes, focus, class-driven visibility and stubbed requests; it has no layout, so
 * `toHaveCSS`, `toBeInViewport` and screenshots do nothing. An unknown call throws.
 */

type Text = RegExp | string;
type TextOptions = { exact?: boolean };
type RoleOptions = TextOptions & {
  checked?: boolean;
  includeHidden?: boolean;
  level?: number;
  name?: Text;
};
type FilterOptions = { has?: PageLocator; hasText?: Text };
type RouteMatcher = RegExp | string | ((url: URL) => boolean);
type RouteHandler = (route: FakeRoute) => unknown;
type PageComponent = (props: {
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<ReactNode> | ReactNode;
type ContextOptions = { viewport?: { height: number; width: number } };
type Fixtures = {
  baseURL: string;
  browser: {
    newContext: (options?: ContextOptions) => Promise<FakeContext>;
    newPage: (options?: ContextOptions) => Promise<FakePage>;
  };
  browserName: string;
  context: FakeContext;
  page: FakePage;
};
type FakeContext = { close: () => Promise<void>; newPage: () => Promise<FakePage> };
type SpecBody = (fixtures: Fixtures, info: typeof testInfo) => unknown;
type UseOptions = {
  colorScheme?: "dark" | "light";
  viewport?: { height: number; width: number };
};
type Spec = { run: (page: FakePage) => Promise<void>; title: string };

const ORIGIN = "http://localhost:3000";
const BOX = { height: 44, width: 44, x: 0, y: 0 };
const TURNS = 60;
const TURN_MS = 50;
const testInfo = {
  attach: async () => undefined,
  outputPath: (...parts: string[]) => parts.join("/"),
  project: { name: "jsdom", use: { baseURL: ORIGIN } },
};

let styleOf: Awaited<ReturnType<typeof createClassStyler>>;
let currentPage: FakePage | undefined;

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/gu, " ").trim();

function matchesText(actual: string, expected: Text, exact = false) {
  const text = squash(actual);
  if (expected instanceof RegExp) return new RegExp(expected).test(text);
  return exact
    ? text === squash(expected)
    : text.toLowerCase().includes(squash(expected).toLowerCase());
}

/** jsdom joins an accessible name from its blocks without the spaces a browser puts between them. */
function matchesName(actual: string, expected: Text, exact?: boolean) {
  if (matchesText(actual, expected, exact)) return true;
  if (expected instanceof RegExp) return false;
  return matchesText(actual.replace(/\s+/gu, ""), expected.replace(/\s+/gu, ""), exact);
}

/** Advances virtual time and lets lazy chunks and effects land. */
async function turn() {
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(TURN_MS);
  });
}

async function eventually(check: () => void) {
  for (let attempt = 0; ; attempt++) {
    try {
      return check();
    } catch (error) {
      if (attempt === TURNS || error instanceof StrictModeError) throw error;
      await turn();
    }
  }
}

class StrictModeError extends Error {}
class ReachedStop extends Error {}

export class PageLocator {
  constructor(
    readonly page: FakePage,
    readonly description: string,
    readonly resolve: () => Element[],
  ) {}

  private derive(description: string, find: (elements: Element[]) => Element[]) {
    return new PageLocator(this.page, `${this.description} ${description}`, () => [
      ...new Set(find(this.resolve())),
    ]);
  }

  private inside(description: string, find: (scope: Element) => Element[]) {
    return this.derive(description, (scopes) => scopes.flatMap(find));
  }

  getByRole(role: string, options: RoleOptions = {}) {
    const { exact, includeHidden, name, ...rest } = options;
    if (this.page.stopAt?.test(String(name))) throw new ReachedStop(String(name));
    return this.inside(`role=${role}[${String(name ?? "")}]`, (scope) =>
      within(scope as HTMLElement)
        .queryAllByRole(role, {
          ...rest,
          hidden: includeHidden,
          ...(name === undefined
            ? {}
            : { name: (accessible: string) => matchesName(accessible, name, exact) }),
        })
        .filter((element) => includeHidden || this.page.isVisible(element)),
    );
  }

  getByText(text: Text, { exact }: TextOptions = {}) {
    return this.inside(`text=${String(text)}`, (scope) => {
      const inner = [...scope.querySelectorAll("*")];
      const matches = (scope instanceof Element ? [scope, ...inner] : inner).filter(
        (element) =>
          !["SCRIPT", "STYLE"].includes(element.tagName) &&
          matchesText(element.textContent, text, exact),
      );
      return matches.filter((element) => !matches.some((other) => other.parentElement === element));
    });
  }

  getByLabel(text: Text, { exact }: TextOptions = {}) {
    return this.inside(`label=${String(text)}`, (scope) =>
      within(scope as HTMLElement).queryAllByLabelText((label) => matchesText(label, text, exact)),
    );
  }

  locator(selector: string, options: FilterOptions = {}) {
    if (this.page.stopAt?.test(selector)) throw new ReachedStop(selector);
    const found = this.inside(selector, (scope) => {
      if (selector === "xpath=..") return scope.parentElement ? [scope.parentElement] : [];
      return [...scope.querySelectorAll(selector)];
    });
    return options.has || options.hasText ? found.filter(options) : found;
  }

  filter({ has, hasText }: FilterOptions) {
    return this.derive(`filter=${String(hasText ?? has?.description)}`, (elements) =>
      elements.filter(
        (element) =>
          (hasText === undefined || matchesText(element.textContent ?? "", hasText)) &&
          (!has || has.resolve().some((inner) => element !== inner && element.contains(inner))),
      ),
    );
  }

  or(other: PageLocator) {
    return new PageLocator(this.page, `${this.description} or ${other.description}`, () => [
      ...new Set([...this.resolve(), ...other.resolve()]),
    ]);
  }

  nth(index: number) {
    return this.derive(`nth=${index}`, (elements) => {
      const element = elements.at(index);
      return element ? [element] : [];
    });
  }

  first() {
    return this.nth(0);
  }

  last() {
    return this.nth(-1);
  }

  async all() {
    return this.resolve().map((_, index) => this.nth(index));
  }

  async innerText() {
    return squash(this.one().textContent);
  }

  async count() {
    return this.resolve().length;
  }

  /** The one element an action or assertion is about; Playwright's strict mode. */
  one(): HTMLElement {
    const elements = this.resolve();
    if (elements.length > 1) {
      throw new StrictModeError(
        `strict mode violation: ${this.description} resolved to ${elements.length} elements`,
      );
    }
    if (!elements[0]) throw new Error(`no element for ${this.description}`);
    return elements[0] as HTMLElement;
  }

  private async actionable() {
    await eventually(() => {
      const element = this.one();
      if (!this.page.isVisible(element)) throw new Error(`${this.description} is hidden`);
      if (element.matches(":disabled")) throw new Error(`${this.description} is disabled`);
    });
    return this.one();
  }

  async click() {
    const element = await this.actionable();
    await this.page.following(() => this.page.user.click(element));
  }

  async press(key: string) {
    const element = await this.actionable();
    act(() => element.focus());
    await this.page.keyboard.press(key);
  }

  async focus() {
    const element = await this.actionable();
    act(() => element.focus());
  }

  async fill(value: string) {
    const element = await this.actionable();
    fireEvent.change(element, { target: { value } });
    await turn();
  }

  /** Without layout, elements stack in document order. */
  async boundingBox() {
    return { ...BOX, y: BOX.height * [...document.querySelectorAll("*")].indexOf(this.one()) };
  }

  async scrollIntoViewIfNeeded() {}

  async isVisible() {
    const elements = this.resolve();
    return elements.length === 1 && this.page.isVisible(elements[0]!);
  }

  async getAttribute(name: string) {
    await eventually(() => this.one());
    return this.one().getAttribute(name);
  }

  async evaluate<Result, Argument>(
    run: (element: HTMLElement, argument: Argument) => Result,
    argument: Argument,
  ) {
    await eventually(() => this.one());
    return run(this.one(), argument);
  }
}

class FakeRoute {
  response: Response | "abort" | "fallback" | undefined;

  constructor(
    private readonly url: URL,
    private readonly init: RequestInit,
  ) {}

  request() {
    return {
      headers: () => Object.fromEntries(new Headers(this.init.headers)),
      method: () => (this.init.method ?? "GET").toUpperCase(),
      postDataJSON: () => JSON.parse(String(this.init.body)) as unknown,
      url: () => this.url.href,
    };
  }

  async fulfill(answer: {
    body?: BodyInit;
    contentType?: string;
    json?: unknown;
    status?: number;
  }) {
    const { body, contentType, json, status = 200 } = answer;
    this.response = new Response(json === undefined ? body : JSON.stringify(json), {
      headers: { "content-type": contentType ?? "application/json" },
      status,
    });
  }

  async abort() {
    this.response = "abort";
  }

  async fallback() {
    this.response = "fallback";
  }

  async continue() {
    this.response = "abort";
  }
}

function routeMatches(matcher: RouteMatcher, url: URL) {
  if (typeof matcher === "function") return matcher(url);
  if (matcher instanceof RegExp) return new RegExp(matcher).test(url.href);
  const pattern = matcher
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((text) => text.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*");
  return new RegExp(`^${pattern}$`, "u").test(url.href);
}

/** Loads the real page component behind a fixture path. */
const PAGES: Record<string, () => Promise<{ default: PageComponent }>> = {
  "/dev/artifact-evidence": () => import("./artifact-evidence/page"),
  "/dev/interaction-motion": () => import("./interaction-motion/page"),
  "/dev/loading-continuity": () => import("./loading-continuity/page"),
  "/dev/copy-states": () => import("./copy-states/page"),
  "/dev/pipeline-layout": () => import("./pipeline-layout/page"),
  "/dev/run-failures": () => import("./run-failures/page"),
  "/dev/sessions-ledger": () => import("./sessions-ledger/page"),
  "/dev/settings": () => import("./settings/page"),
  "/dev/stage-startup": () => import("./stage-startup/page"),
  "/login": () => import("../login/page"),
};

export class FakePage {
  readonly user: UserEvent = userEvent.setup({
    advanceTimers: async (ms) => void (await vi.advanceTimersByTimeAsync(ms)),
    pointerEventsCheck: 0,
  });
  browserName = "chromium";
  /** A selector or role name the spec run ends at, for steps past it that need a real browser. */
  stopAt: RegExp | undefined;
  private readonly routes: [RouteMatcher, RouteHandler][] = [];
  private readonly root = new PageLocator(this, "page", () => [document as unknown as Element]);
  private readonly displays = new Map<string, Styles>();
  private readonly initScripts: (() => void)[] = [];
  private colorScheme = "light";
  private size = { height: 720, width: 1280 };

  readonly keyboard = {
    press: async (key: string) => {
      const [modifier, main] = key.includes("+") ? key.split("+") : [undefined, key];
      const press = `{${main}}`;
      await this.following(() =>
        this.user.keyboard(modifier ? `{${modifier}>}${press}{/${modifier}}` : press),
      );
    },
  };
  readonly clock = { setFixedTime: async (time: Date) => void vi.setSystemTime(time) };
  readonly mouse = { move: async () => undefined };

  getByRole = this.root.getByRole.bind(this.root);
  getByText = this.root.getByText.bind(this.root);
  getByLabel = this.root.getByLabel.bind(this.root);
  locator = this.root.locator.bind(this.root);

  isVisible(element: Element) {
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.hasAttribute("hidden") || (node as HTMLElement).style?.display === "none") {
        return false;
      }
      const details: HTMLDetailsElement | null | undefined = node.parentElement?.closest("details");
      // From 640px `globals.css` shows a settings section whether or not it is open.
      const forcedOpen = details?.matches(".settings-disclosure") && this.size.width >= 640;
      if (details && !details.open && !forcedOpen && node.parentElement === details) {
        if (node !== details.querySelector(":scope > summary")) return false;
      }
      const styles = this.stylesOf(node.getAttribute("class") ?? "");
      if (styles.display === "none" || styles.visibility === "hidden") return false;
    }
    return true;
  }

  stylesOf(classes: string) {
    const key = `${this.size.width} ${classes}`;
    let styles = this.displays.get(key);
    if (!styles) {
      styles = styleOf(classes, { coarsePointer: false, widthRem: this.size.width / 16 });
      this.displays.set(key, styles);
    }
    return styles;
  }

  async route(matcher: RouteMatcher, handler: RouteHandler) {
    this.routes.unshift([matcher, handler]);
  }

  async answer(input: RequestInfo | URL, init: RequestInit = {}) {
    const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN);
    for (const [matcher, handler] of this.routes) {
      if (!routeMatches(matcher, url)) continue;
      const route = new FakeRoute(url, init);
      await handler(route);
      if (route.response instanceof Response) return route.response;
      if (route.response === "abort") break;
    }
    throw new TypeError("Failed to fetch");
  }

  /** Runs an interaction, then opens the link it activated unless the app handled the click. */
  async following(interact: () => Promise<void>) {
    let destination: string | undefined;
    const follow = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!link) return;
      if (!event.defaultPrevented) destination = (link as HTMLAnchorElement).href;
      event.preventDefault();
    };
    window.addEventListener("click", follow);
    try {
      await act(interact);
    } finally {
      window.removeEventListener("click", follow);
    }
    if (destination) await this.goto(destination);
    else await turn();
  }

  async goto(target: string) {
    const url = new URL(target, ORIGIN);
    const load = PAGES[url.pathname];
    if (!load) throw new Error(`No fixture page for ${url.pathname}`);
    cleanup();
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    for (const script of this.initScripts) script();
    document.documentElement.dataset.theme =
      localStorage.getItem("wallie-theme") ?? this.colorScheme;
    const page = await (
      await load()
    ).default({
      searchParams: Promise.resolve(Object.fromEntries(url.searchParams)),
    });
    await act(async () => {
      render(<OverlayProvider>{page}</OverlayProvider>);
    });
    const html = document.documentElement.outerHTML;
    await turn();
    return { text: async () => html };
  }

  async reload() {
    await this.goto(window.location.href);
  }

  url() {
    return window.location.href;
  }

  viewportSize() {
    return this.size;
  }

  async setViewportSize(size: { height: number; width: number }) {
    this.size = size;
    Object.assign(window, { innerHeight: size.height, innerWidth: size.width });
  }

  async evaluate<Result, Argument>(run: (argument: Argument) => Result, argument: Argument) {
    let result!: Awaited<Result>;
    await act(async () => {
      result = await run(argument);
    });
    return result;
  }

  async addInitScript<Argument>(script: (argument: Argument) => void, argument: Argument) {
    this.initScripts.push(() => script(argument));
  }
  /** axe needs layout; its scans report nothing here. */
  async addScriptTag() {
    Object.assign(window, { axe: { run: async () => ({ violations: [] }) } });
  }
  async emulateMedia({ colorScheme }: { colorScheme?: "dark" | "light" }) {
    if (colorScheme) this.colorScheme = colorScheme;
  }
  async close() {}
  on() {}
  off() {}
  async setContent() {}
  async waitForFunction() {}
  async screenshot() {
    return Buffer.alloc(0);
  }
  async waitForTimeout() {
    await turn();
  }

  async waitForLoadState() {
    await turn();
  }
}

/** Playwright's web-first matchers, each a check that must eventually pass (or fail for `not`). */
const MATCHERS = {
  toBeAttached: (target: PageLocator) => target.one().isConnected,
  toBeChecked: (target: PageLocator, options?: { checked?: boolean }) =>
    (target.one() as HTMLInputElement).checked === (options?.checked ?? true),
  toBeDisabled: (target: PageLocator) => target.one().matches(":disabled"),
  toBeEnabled: (target: PageLocator) => !target.one().matches(":disabled"),
  toBeFocused: (target: PageLocator) => target.one() === document.activeElement,
  toBeHidden: (target: PageLocator) =>
    target.resolve().every((element) => !target.page.isVisible(element)),
  toBeInViewport: () => true,
  toBeVisible: (target: PageLocator) => target.page.isVisible(target.one()),
  toContainText: (target: PageLocator, text: Text) => {
    const actual = squash(target.one().textContent);
    return text instanceof RegExp ? new RegExp(text).test(actual) : actual.includes(squash(text));
  },
  toHaveAccessibleName: (target: PageLocator, name: Text) => {
    const element = target.one();
    const label = element.getAttribute("aria-label") ?? element.textContent ?? "";
    return matchesText(label, name, true);
  },
  toHaveAccessibleDescription: (target: PageLocator, text: string) => {
    const ids = target.one().getAttribute("aria-describedby")?.split(/\s+/u) ?? [];
    return squash(ids.map((id) => document.getElementById(id)?.textContent).join(" ")) === text;
  },
  toHaveAttribute: (target: PageLocator, name: string, value?: Text) => {
    const actual = target.one().getAttribute(name);
    if (value === undefined) return actual !== null;
    return value instanceof RegExp ? new RegExp(value).test(actual ?? "") : actual === value;
  },
  toHaveCount: (target: PageLocator, count: number) => target.resolve().length === count,
  toHaveCSS: () => true,
  toHaveText: (target: PageLocator, text: Text | Text[]) => {
    const expected = Array.isArray(text) ? text : [text];
    const actual = Array.isArray(text) ? target.resolve() : [target.one()];
    return (
      actual.length === expected.length &&
      expected.every((value, index) => matchesText(actual[index]!.textContent ?? "", value, true))
    );
  },
  toHaveURL: (_: FakePage, expected: RegExp | string | ((url: URL) => boolean)) => {
    if (typeof expected === "function") return expected(new URL(window.location.href));
    return expected instanceof RegExp
      ? new RegExp(expected).test(window.location.href)
      : new URL(expected, ORIGIN).href === window.location.href;
  },
  toHaveValue: (target: PageLocator, value: string) =>
    (target.one() as HTMLInputElement).value === value,
} as const;

type PageAssertions = Record<keyof typeof MATCHERS, (...args: unknown[]) => Promise<void>>;

function pageExpect(
  target: FakePage | PageLocator,
  message?: string,
): PageAssertions & { not: PageAssertions };
function pageExpect(target: unknown, message?: string): ReturnType<typeof valueExpect>;
function pageExpect(target: unknown, message?: string): unknown {
  if (!(target instanceof PageLocator) && !(target instanceof FakePage)) {
    return valueExpect(target, message);
  }
  const assertions = (negated: boolean) =>
    Object.fromEntries(
      Object.entries(MATCHERS).map(([name, matcher]) => [
        name,
        async (...args: unknown[]) =>
          eventually(() => {
            const passes = (matcher as (...all: unknown[]) => boolean)(target, ...args);
            const subject = target instanceof PageLocator ? target.description : "page";
            const actual =
              target instanceof PageLocator
                ? target.resolve().map((element) => squash(element.textContent).slice(0, 200))
                : window.location.href;
            valueExpect(
              passes,
              `${subject} ${negated ? "not " : ""}${name}(${args.map(String).join(", ")}); found ${JSON.stringify(actual)}`,
            ).toBe(!negated);
          }),
      ]),
    ) as PageAssertions;
  return { ...assertions(false), not: assertions(true) };
}

async function poll(read: () => unknown, check: (actual: unknown) => void) {
  for (let attempt = 0; ; attempt++) {
    try {
      return check(await read());
    } catch (error) {
      if (attempt === TURNS) throw error;
      await turn();
    }
  }
}

pageExpect.poll = (read: () => unknown) => ({
  toBe: (value: unknown) => poll(read, (actual) => valueExpect(actual).toBe(value)),
  toEqual: (value: unknown) => poll(read, (actual) => valueExpect(actual).toEqual(value)),
});

let collected: Spec[] = [];
let scopes: { hooks: SpecBody[]; options: UseOptions; title: string }[] = [
  { hooks: [], options: {}, title: "" },
];

type FixtureOverrides = {
  page?: (
    fixtures: Fixtures,
    use: (page: FakePage) => Promise<void>,
    info: typeof testInfo,
  ) => unknown;
};

type SpecTest = {
  (title: string, ...rest: unknown[]): void;
  beforeEach: (hook: SpecBody) => void;
  describe: (title: string, body: () => void) => void;
  extend: (override: FixtureOverrides) => SpecTest;
  info: () => typeof testInfo;
  setTimeout: () => void;
  skip: () => void;
  use: (options: UseOptions) => void;
};

function createTest(overrides: FixtureOverrides[] = []): SpecTest {
  const register = (title: string, ...rest: unknown[]) => {
    const body = rest.at(-1) as SpecBody;
    const hooks = scopes.flatMap((scope) => scope.hooks);
    const options: UseOptions = Object.assign({}, ...scopes.map((scope) => scope.options));
    collected.push({
      title: [...scopes.map((scope) => scope.title), title].filter(Boolean).join(" > "),
      run: async (page) => {
        if (options.viewport) await page.setViewportSize(options.viewport);
        await page.emulateMedia(options);
        const newContext = async ({ viewport }: ContextOptions = {}) => {
          if (viewport) await page.setViewportSize(viewport);
          return { close: async () => undefined, newPage: async () => page };
        };
        const fixtures: Fixtures = {
          baseURL: ORIGIN,
          browser: {
            newContext,
            newPage: async (options) => (await newContext(options)).newPage(),
          },
          browserName: page.browserName,
          context: await newContext(),
          page,
        };
        const start = overrides.reduce<() => Promise<void>>(
          (next, override) =>
            override.page
              ? async () => {
                  await override.page!(fixtures, () => next(), testInfo);
                }
              : next,
          async () => {
            for (const hook of hooks) await hook(fixtures, testInfo);
            await body(fixtures, testInfo);
          },
        );
        await start();
      },
    });
  };
  return Object.assign(register, {
    beforeEach: (hook: SpecBody) => scopes.at(-1)!.hooks.push(hook),
    describe: (title: string, body: () => void) => {
      scopes.push({ hooks: [], options: {}, title });
      body();
      scopes.pop();
    },
    extend: (override: FixtureOverrides) => createTest([...overrides, override]),
    info: () => testInfo,
    setTimeout() {},
    skip() {},
    use: (options: UseOptions) => Object.assign(scopes.at(-1)!.options, options),
  });
}

/** What a spec gets from `@playwright/test`. */
export const playwrightModule = { expect: pageExpect, test: createTest() };

const specs = new Map<string, Spec[]>();

/** Evaluates a spec file, once however often it is asked for, and returns the tests it declares. */
export async function collectSpec(name: string, load: () => Promise<unknown>) {
  let tests = specs.get(name);
  if (!tests) {
    collected = [];
    scopes = [{ hooks: [], options: {}, title: "" }];
    await load();
    tests = collected;
    specs.set(name, tests);
  }
  return tests;
}

/** Runs one spec test on a fresh page, up to `stopAt` when given. */
export async function runSpec(spec: Spec, stopAt?: RegExp) {
  const page = new FakePage();
  page.stopAt = stopAt;
  currentPage = page;
  try {
    await spec.run(page);
    if (stopAt) throw new Error(`${spec.title} never reached ${stopAt.source}`);
  } catch (error) {
    if (!(error instanceof ReachedStop)) throw error;
  } finally {
    cleanup();
    currentPage = undefined;
  }
}

/** The one page token used in a `min-height`, from the stylesheet that declares it. */
const shellScrollPadding = /--shell-scroll-padding: ([^;]+);/u.exec(
  readFileSync("src/app/globals.css", "utf8"),
)![1]!;

/** Resolves a sum over window height, root ems and safe areas (0 here) to px, as a browser does. */
function resolveHeight(value: string) {
  const sum = value
    .replaceAll("var(--shell-scroll-padding)", shellScrollPadding)
    .replace(/calc|env\([\w-]+\)/gu, (part) => (part === "calc" ? "" : "0"))
    .replace(/([\d.]+)svh/gu, (_, share: string) => `${(Number(share) * window.innerHeight) / 100}`)
    .replace(/([\d.]+)rem/gu, (_, ems: string) => `${Number(ems) * 16}`);
  if (!/^[\d\s.()+-]+$/u.test(sum)) return value;
  return `${(new Function(`return ${sum};`) as () => number)()}px`;
}

/** Browser APIs jsdom lacks, virtual time, and requests answered by the running spec. */
export async function setUpBrowser() {
  styleOf ??= await createClassStyler();
  configure({ reactStrictMode: false });
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  class Observer {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("ResizeObserver", Observer);
  // Testing Library drives fake timers only through a `jest` global.
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  vi.stubGlobal("matchMedia", (media: string) => ({
    addEventListener() {},
    get matches() {
      const width = /^\((min|max)-width: ([\d.]+)(px|rem)\)$/u.exec(media);
      if (!width) return media.includes("reduce");
      const bound = Number(width[2]) * (width[3] === "rem" ? 16 : 1);
      return width[1] === "min" ? window.innerWidth >= bound : window.innerWidth <= bound;
    },
    media,
    removeEventListener() {},
  }));
  // Only what the element's own classes declare, resolved from the compiled stylesheet.
  const computedStyle = window.getComputedStyle.bind(window);
  vi.stubGlobal("getComputedStyle", (element: Element, pseudo?: string) => {
    const base = computedStyle(element, pseudo);
    const styles = currentPage?.stylesOf(element.getAttribute("class") ?? "") ?? {};
    return new Proxy(base, {
      get(target, key) {
        const property = String(key).replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
        const declared = styles[property];
        if (declared) return property === "min-height" ? resolveHeight(declared) : declared;
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  vi.stubGlobal("scrollTo", (...to: [ScrollToOptions] | [number, number]) => {
    vi.stubGlobal("scrollY", typeof to[0] === "number" ? to[1] : (to[0].top ?? 0));
  });
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    currentPage!.answer(input, init),
  );
  // Without layout the page is exactly the size of the window and every element is one touch
  // target at the origin, so popovers count as anchored on screen.
  for (const [property, size] of [
    ["clientHeight", "innerHeight"],
    ["clientWidth", "innerWidth"],
    ["scrollWidth", "innerWidth"],
  ] as const) {
    Object.defineProperty(document.documentElement, property, {
      configurable: true,
      get: () => window[size],
    });
  }
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    ...BOX,
    bottom: BOX.height,
    left: 0,
    right: BOX.width,
    toJSON: () => BOX,
    top: 0,
  });
  Object.assign(document, {
    fonts: { ready: Promise.resolve() },
    scrollingElement: document.documentElement,
  });
  Object.assign(HTMLElement.prototype, {
    hasPointerCapture: () => false,
    releasePointerCapture() {},
    scrollIntoView() {},
    setPointerCapture() {},
  });
}

export function tearDownBrowser() {
  localStorage.clear();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
}
