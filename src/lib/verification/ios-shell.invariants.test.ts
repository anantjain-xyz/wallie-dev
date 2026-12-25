// @vitest-environment jsdom

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

const mobile = join(process.cwd(), "mobile");
const swiftDirectory = join(mobile, "ios/App/App");
const swift = readdirSync(swiftDirectory)
  .filter((name) => name.endsWith(".swift"))
  .map((name) => readFileSync(join(swiftDirectory, name), "utf8").replace(/^\s*\/\/.*$/gm, ""))
  .join("\n");

type SwiftClass = { name: string; parents: string; body: string };
const classes: SwiftClass[] = swift
  .split(/^(?=[\w@() ,*]*\b(?:class|struct) \w+)/m)
  .flatMap((source) => {
    const header = /^[\w@() ,*]*\b(?:class|struct) (\w+)(?::([^{]*))?\{/.exec(source);
    return header ? [{ name: header[1], parents: header[2] ?? "", body: source }] : [];
  });
function swiftClass(name: string) {
  const found = classes.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`No Swift class ${name}`);
  return found;
}

describe("iOS shell bundle", () => {
  const config = JSON.parse(readFileSync(join(mobile, "capacitor.config.json"), "utf8")) as {
    webDir: string;
    server: Record<string, unknown>;
  };
  const bundledPaths = Object.entries(config.server).filter(([key]) => key.endsWith("Path"));

  // Fix: 61d06dbd (#1320)
  it.each(bundledPaths)(
    "holds the file that capacitor.config.json names in server.%s",
    (_, path) => {
      const file = join(mobile, config.webDir, String(path));
      expect(existsSync(file) && statSync(file).isFile(), file).toBe(true);
    },
  );
});

describe("iOS shell web views", () => {
  // Fix: 13cfc028 (#1322)
  it("can all be swiped back and forward", () => {
    const owners = classes.filter(
      ({ body, parents }) =>
        parents.includes("CAPBridgeViewController") || /\bWKWebView\(/.test(body),
    );
    expect(owners.length).toBeGreaterThan(1);
    expect(
      owners
        .filter(({ body }) => !/\ballowsBackForwardNavigationGestures = true\b/.test(body))
        .map(({ name }) => name),
    ).toEqual([]);
  });

  type Rect = { top: number; bottom: number; leading: number; trailing: number };

  /** Solves the edge constraints the app's root controller puts on the web view. */
  function webViewFrame(screen: Rect, safeArea: Rect): Partial<Rect> {
    const made = /func makeUIViewController\([^)]*\) -> \w+ \{\s*(\w+)\(\)\s*\}/.exec(
      swiftClass("CapacitorView").body,
    );
    const root = swiftClass(made![1]);
    // Capacitor makes the web view the root view of its own controller, so it fills the screen.
    if (root.parents.includes("CAPBridgeViewController")) return screen;

    const guides: Record<string, Rect> = { view: screen };
    for (const [, name] of root.body.matchAll(/let (\w+) = view\.safeAreaLayoutGuide\b/g)) {
      guides[name] = safeArea;
    }
    const [, active] = /NSLayoutConstraint\.activate\(\[([^\]]*)\]\)/.exec(root.body)!;
    const frame: Partial<Rect> = {};
    for (const line of active.split("\n").map((text) => text.trim().replace(/,$/, ""))) {
      if (!line) continue;
      const constraint =
        /^webView\.(top|bottom|leading|trailing)Anchor\.constraint\(equalTo: (\w+)\.(top|bottom|leading|trailing)Anchor\)$/.exec(
          line,
        );
      if (!constraint) throw new Error(`Unmodelled constraint: ${line}`);
      const [, edge, guide, anchor] = constraint;
      frame[edge as keyof Rect] = guides[guide][anchor as keyof Rect];
    }
    return frame;
  }

  // Fix: 13cfc028 (#1322)
  it("are laid out on exactly the safe area, for every screen size and inset", () => {
    const inset = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 60 }));
    fc.assert(
      fc.property(
        fc.integer({ min: 320, max: 1400 }),
        fc.integer({ min: 320, max: 1400 }),
        fc.record({ top: inset, bottom: inset, leading: inset, trailing: inset }),
        (width, height, insets) => {
          const safeArea = {
            top: insets.top,
            bottom: height - insets.bottom,
            leading: insets.leading,
            trailing: width - insets.trailing,
          };
          const screen = { top: 0, bottom: height, leading: 0, trailing: width };
          expect(webViewFrame(screen, safeArea)).toEqual(safeArea);
        },
      ),
    );
  });
});

/** The scripts that the plugins registered with the main web view inject into every page. */
function injectedPageScripts() {
  const registered = swiftClass("WallieBridgeViewController").body.matchAll(
    /registerPluginInstance\((\w+)\(\)\)/g,
  );
  return [...registered].flatMap(([, name]) => {
    const { body } = swiftClass(name);
    const script = /let pageScript = """\n([\s\S]*?)\n\s*"""/.exec(body)?.[1];
    if (!script || !body.includes("WKUserScript(source: Self.pageScript")) return [];
    return [
      script.replace(/\\\((\w+)\)/g, (_, constant: string) => {
        const value = new RegExp(`let ${constant} = "([^"\\\\]*)"`).exec(body);
        if (!value) throw new Error(`Unmodelled interpolation ${constant}`);
        return value[1];
      }),
    ];
  });
}

describe("iOS shell downloads", () => {
  afterEach(() => vi.unstubAllGlobals());

  type Click = {
    how: "attached" | "nested" | "detached";
    link: "blob" | "data" | "https";
    download: string | null;
    bytes: Uint8Array;
    readable: boolean;
    pageStopsEvent: boolean;
  };
  const click: fc.Arbitrary<Click> = fc.record({
    how: fc.constantFrom("attached", "nested", "detached"),
    link: fc.constantFrom("blob", "blob", "data", "https"),
    download: fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom("export.csv", "", "a b/ü.json") },
      { weight: 2, arbitrary: fc.string({ unit: "grapheme", maxLength: 12 }) },
      { weight: 1, arbitrary: fc.constant(null) },
    ),
    bytes: fc.uint8Array({ maxLength: 40 }),
    readable: fc.oneof({ weight: 6, arbitrary: fc.constant(true) }, fc.constant(false)),
    pageStopsEvent: fc.boolean(),
  });

  const posted: unknown[] = [];
  const memory = new Map<string, { bytes: Uint8Array; readable: boolean }>();
  let installed = false;

  function installPageScripts() {
    vi.stubGlobal("fetch", (url: string) => {
      // Read when fetch is called: the page may revoke the URL straight afterwards.
      const file = memory.get(url);
      return file?.readable
        ? Promise.resolve({ blob: async () => new Blob([file.bytes.slice()]) })
        : Promise.reject(new TypeError("Load failed"));
    });
    if (installed) return;
    installed = true;
    const handler = { postMessage: (message: unknown) => void posted.push(message) };
    Object.assign(window, {
      webkit: { messageHandlers: new Proxy({}, { get: () => handler }) },
    });
    for (const script of injectedPageScripts()) new Function(script)();
  }

  function perform(step: Click, index: number) {
    const anchor = document.createElement("a");
    anchor.href =
      step.link === "blob"
        ? `blob:https://www.wallie.dev/${index}`
        : step.link === "data"
          ? `data:text/plain,${index}`
          : `https://www.wallie.dev/file/${index}`;
    if (step.download !== null) anchor.setAttribute("download", step.download);
    const child = anchor.appendChild(document.createElement("span"));
    memory.set(anchor.href, step);

    let leftToPage = false;
    anchor.addEventListener("click", (event) => {
      leftToPage = !event.defaultPrevented;
      if (step.pageStopsEvent) event.stopPropagation();
      event.preventDefault(); // jsdom cannot follow the link
    });
    if (step.how !== "detached") document.body.append(anchor);
    (step.how === "nested" ? child : anchor).click();
    anchor.remove();
    memory.delete(anchor.href);
    return leftToPage;
  }

  // Fix: 13cfc028 (#1322)
  it("post the exact name and bytes of every in-memory file whose link is tapped or click()ed, once, and leave other links alone", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(click, { minLength: 1, maxLength: 5 }), async (steps) => {
        installPageScripts();
        posted.length = 0;
        const isFile = (step: Click) => step.link !== "https" && step.download !== null;
        for (const [index, step] of steps.entries()) {
          expect(perform(step, index), JSON.stringify(step)).toBe(!isFile(step));
        }
        const expected = steps.filter(isFile).map((step) => ({
          name: step.download,
          ...(step.readable
            ? { base64: Buffer.from(step.bytes).toString("base64") }
            : { error: "TypeError: Load failed" }),
        }));
        await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(expected.length), {
          interval: 1,
        });
        await new Promise((resolve) => setTimeout(resolve, 0)); // a second copy would be here by now
        const key = (value: unknown) => JSON.stringify(value);
        expect(posted.map(key).sort()).toEqual(expected.map(key).sort());
      }),
      { numRuns: 60 },
    );
  });
});
