"use client";

import {
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";

import type { GlassCardProps } from "@/components/liquid-glass/glass-card";
import type { GlassLayerProps } from "@/components/liquid-glass/glass-layer";
import type { GlassLensProps } from "@/components/liquid-glass/glass-lens";

/**
 * Wallie's entry point to the Liquid Glass kit (`src/components/liquid-glass`, copied verbatim).
 *
 * The WebGL2 engine never blocks a page: it is fetched once the browser is idle after hydration, so
 * it costs no first-load JavaScript and server-rendered markup is unchanged. Until it arrives, and
 * wherever it cannot or should not draw, every surface keeps the CSS look in globals.css.
 */
type GlassKit = {
  GlassCard: ComponentType<GlassCardProps>;
  GlassLayer: ComponentType<GlassLayerProps>;
  GlassLens: ComponentType<GlassLensProps>;
};

let kit: GlassKit | null = null;
let requested = false;
/** Set once, on the first mount: null where there is no WebGL2 to draw with. */
let noGlass: MediaQueryList | null | undefined;
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/**
 * Flat system colours and "reduce transparency" both ask for no glass, also when they are turned on
 * while the page is open: the glass then goes, and it comes back when they are turned off.
 */
function glassWanted() {
  if (noGlass === undefined) {
    noGlass = null;
    if (typeof WebGL2RenderingContext !== "undefined" && typeof window.matchMedia === "function") {
      noGlass = window.matchMedia(
        "(forced-colors: active), (prefers-reduced-transparency: reduce)",
      );
      noGlass.addEventListener("change", () => {
        requestKit();
        notify();
      });
    }
  }
  return noGlass !== null && !noGlass.matches;
}

/** The names software renderers give themselves: SwiftShader, Mesa and Windows' fallback. */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render/iu;

/** Without a GPU the browser draws WebGL on the CPU, and the glass would stall every update. */
function drawsOnGpu() {
  // Chromium ignores this flag for SwiftShader, so the renderer's name is checked as well.
  const probe = document
    .createElement("canvas")
    .getContext("webgl2", { failIfMajorPerformanceCaveat: true });
  if (!probe) return false;
  const debug = probe.getExtension("WEBGL_debug_renderer_info");
  const renderer: unknown = probe.getParameter(
    debug ? debug.UNMASKED_RENDERER_WEBGL : probe.RENDERER,
  );
  probe.getExtension("WEBGL_lose_context")?.loseContext();
  return !SOFTWARE_RENDERER.test(String(renderer));
}

function requestKit() {
  if (requested || !glassWanted()) return;
  requested = true;
  const load = () => {
    if (!drawsOnGpu()) return;
    void import("@/components/ui/glass-kit").then(
      (loaded) => {
        kit = loaded;
        notify();
      },
      () => {
        // Offline or a stale deployment: the CSS look stays, and the next mount may try again.
        requested = false;
      },
    );
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(load, { timeout: 2000 });
  } else {
    window.setTimeout(load, 200);
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  requestKit();
  return () => {
    listeners.delete(listener);
  };
}

const kitSnapshot = () => (noGlass?.matches ? null : kit);
const serverSnapshot = () => null;

/** The loaded kit, or null while the CSS look stands in for it. */
export function useGlassKit() {
  return useSyncExternalStore(subscribe, kitSnapshot, serverSnapshot);
}

/** Bars that stay in place while the page scrolls under them. */
const PINNED = "[data-shell-header], .ui-pinned-bar, [data-glass-pinned]";
/** Rows repeat their buttons, and each piece of clear glass pictures the page as it scrolls in. */
const ROW = "li, tr";
/** Dialogs, sheets and toasts: clear glass in one pictures the page behind it, not the pane. */
const FLOATING = "[data-glass-skip]";

/**
 * Which glass suits a host. Coloured buttons are painted in their own colour (`tinted`); neutral
 * ones are clear frosted glass; a control styled without a fill (a quiet text action) gets none.
 * In a pinned bar neutral ones keep the CSS look: the bar is frosted already, and clear glass in it
 * would picture the page again on every frame of a scroll. The same goes for the rows of a list.
 * In a dialog it would show a dark or red button of the page underneath the label.
 */
function glassFor(host: Element): GlassLayerProps | null {
  if (host.matches(".ui-button-primary, .ui-button-danger")) return { material: "tinted" };
  if (host.matches(".bg-transparent, .ui-link-action")) return null;
  if (host.closest(`${PINNED}, ${ROW}, ${FLOATING}`)) return null;
  return { material: "clear", surface: "hybrid" };
}

/**
 * Draws its parent element as liquid glass. Render it as the parent's FIRST child. Without props
 * the glass follows the parent's button class; pass GlassLayer's own props to choose another.
 */
export function GlassFill(props: GlassLayerProps) {
  const glass = useGlassKit();
  if (!glass) return null;
  return <GlassHost Layer={glass.GlassLayer} {...props} />;
}

/**
 * The kit's glass for everything that opens over the page (its dialog, menu and toast share these
 * optics). The tint differs: the kit covers 60% of the page, and here the cover is the least that
 * keeps every text colour at WCAG AA over any content, black or white. Dark panes take the
 * colour of --surface-overlay instead of the kit's black, and keep a line inside the rim, so they
 * stand off a near-black page.
 */
const PANE: GlassLayerProps = {
  blur: 10.25,
  optics: {
    bendCurve: 12,
    bendDepth: 0.7,
    bendMode: "radial",
    borderAlpha: 0,
    borderColor: "#000000",
    cursorLight: false,
    dark: { borderAlpha: 0.14, borderColor: "#ffffff", tint: 0.88, tintColor: "#272727" },
    dispersion: 0,
    frame: true,
    frostEdge: 1.15,
    frostMix: 0.89,
    light: 0,
    saturation: 1.5,
    shadow: 0,
  },
  surface: "liquid",
  swell: false,
  tint: 0.86,
};

/**
 * Draws a floating surface (dialog, sheet, menu, toast) as one pane of glass. FIRST child of the
 * surface, which must not clip its overflow: the glass is drawn a little past its edge, so long
 * content scrolls in an element inside. Mark the surface `data-glass-skip`, so that glass above it
 * pictures the page.
 */
export function GlassPane({ slack }: Pick<GlassLayerProps, "slack">) {
  return <GlassFill {...PANE} slack={slack} />;
}

function GlassHost({
  Layer,
  ...props
}: GlassLayerProps & { Layer: ComponentType<GlassLayerProps> }) {
  const [host, setHost] = useState<Element | null>(null);
  const markerRef = useCallback((marker: HTMLSpanElement | null) => {
    setHost(marker?.parentElement ?? null);
  }, []);
  const given = Object.keys(props).length > 0;
  // A toggle can turn from neutral to primary without this component rendering again.
  const watchClass = useCallback(
    (onChange: () => void) => {
      if (!host || given) return () => {};
      const observer = new MutationObserver(onChange);
      observer.observe(host, { attributeFilter: ["class"] });
      return () => observer.disconnect();
    },
    [given, host],
  );
  useSyncExternalStore(watchClass, () => host?.className ?? "", serverClass);
  const layer = !host ? null : given ? props : glassFor(host);
  const drawn = layer !== null;
  // Marks the host here rather than in every caller, so markup without glass carries no trace of it.
  useLayoutEffect(() => {
    if (!host || !drawn) return;
    host.setAttribute("data-glass-host", "");
    return () => {
      host.removeAttribute("data-glass-host");
      host.removeAttribute("data-glass-ready");
    };
  }, [drawn, host]);
  return (
    <>
      {layer ? <Layer {...layer} /> : null}
      <span aria-hidden="true" hidden ref={markerRef} />
    </>
  );
}

const serverClass = () => "";
