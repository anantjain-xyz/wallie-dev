/**
 * One requestAnimationFrame loop for every Wallie on the page. Each frame steps each simulation
 * once and writes the SVG attributes that changed straight to the DOM, so no React component
 * re-renders while Wallie moves. Off-screen Wallies and hidden tabs are skipped; under reduced
 * motion every Wallie holds its mood's resting pose.
 *
 * Every frame costs a style, layout and paint pass of the whole page, so the loop stops once every
 * visible Wallie rests. A new mood or `wakeWallies` (the pointer, the caret, a poke) starts it
 * again, and every few seconds one resting Wallie stirs.
 */

import { allowsMotion, subscribeToMotionPreference } from "@/components/ui/motion";
import {
  setWallieMood,
  stepWallie,
  stirWallie,
  type WallieGeometry,
  type WallieMood,
  type WallieSim,
  wallieGeometry,
  wallieRests,
} from "./wallie-rig";

type Attributes = Record<string, string | number>;

/** One SVG element: tag, attributes (React names) and children. Strings are text. */
export type WallieNode = [tag: string, attributes: Attributes, children?: (WallieNode | string)[]];

export type WallieView = {
  el: SVGSVGElement;
  sim: WallieSim;
  mood: WallieMood;
  /** A short-lived mood that wins over `mood`, set by `wallieHooks.frame`. */
  override?: WallieMood;
  draw: (g: WallieGeometry) => WallieNode[];
  rest: () => WallieGeometry;
  /** What the last paint wrote; null when the DOM may differ, so the next paint writes everything. */
  painted: WallieNode[] | null;
  on: boolean;
};

export const wallieViews = new Set<WallieView>();

/** Runs at the start of each frame, before any simulation steps. Bot avatars set it. */
export const wallieHooks: { frame?: (dt: number, now: number) => void } = {};

let raf = 0;
let last = 0;
let stirTimer: ReturnType<typeof setTimeout> | undefined;
let motion = true;
let observer: IntersectionObserver | undefined;

function paintNodes(
  parent: Element,
  nodes: (WallieNode | string)[],
  before?: (WallieNode | string)[],
) {
  nodes.forEach((node, index) => {
    const el = parent.children[index];
    if (typeof node === "string" || !el) return;
    const previous = before?.[index] as WallieNode | undefined;
    for (const name in node[1]) {
      const value = node[1][name]!;
      if (previous?.[1][name] !== value) {
        el.setAttribute(
          name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()),
          String(value),
        );
      }
    }
    if (node[2]) paintNodes(el, node[2], previous?.[2]);
  });
}

function paint(view: WallieView, g: WallieGeometry) {
  const nodes = view.draw(g);
  paintNodes(view.el, nodes, view.painted ?? undefined);
  view.painted = nodes;
}

/**
 * Call after React renders a view. React rewrote some attributes, so the next frame writes them
 * all and picks up a new mood; without motion the view takes its mood's resting pose now.
 */
export function refreshWallie(view: WallieView) {
  view.painted = null;
  if (motion) schedule();
  else paint(view, view.rest());
}

/** Make these simulations lively and start the loop if it was asleep. */
export function wakeWallies(sims: Iterable<WallieSim>) {
  for (const sim of sims) sim.quiet = 0;
  schedule();
}

/** The mood a view shows now. */
const moodOf = (view: WallieView) => view.override ?? view.mood;

function tick(now: number) {
  raf = 0;
  const dt = last ? (now - last) / 1000 : 0;
  last = now;
  wallieHooks.frame?.(dt, now);
  const stepped = new Map<WallieSim, boolean>();
  for (const view of wallieViews) {
    if (!view.on) continue;
    let moves = stepped.get(view.sim);
    if (moves === undefined) {
      setWallieMood(view.sim, moodOf(view));
      moves = !wallieRests(view.sim);
      stepped.set(view.sim, moves);
      if (moves) stepWallie(view.sim, dt);
    }
    if (moves || !view.painted) paint(view, wallieGeometry(view.sim));
  }
  schedule();
}

function schedule() {
  const visible =
    motion && document.visibilityState === "visible"
      ? [...wallieViews].filter((view) => view.on)
      : [];
  // The first visible view of a simulation sets its mood, so when that view goes away the next one
  // may bring a different mood to a simulation that rests.
  const driven = new Set<WallieSim>();
  const busy = visible.some((view) => {
    const newMood = !driven.has(view.sim) && moodOf(view) !== view.sim.mood;
    driven.add(view.sim);
    return newMood || !view.painted || !wallieRests(view.sim);
  });
  if (!busy) {
    cancelAnimationFrame(raf);
    raf = last = 0;
  } else if (!raf) raf = requestAnimationFrame(tick);
  if (!visible.length) {
    clearTimeout(stirTimer);
    stirTimer = undefined;
  } else stirTimer ??= setTimeout(stir, 4000 + Math.random() * 4000);
}

/** One resting Wallie blinks or hops, so a still page keeps a sign of life for a few frames. */
function stir() {
  stirTimer = undefined;
  const resting = [...wallieViews].filter(
    (view) => view.on && view.sim.mood !== "sleeping" && wallieRests(view.sim),
  );
  const view = resting[Math.floor(Math.random() * resting.length)];
  if (view) stirWallie(view.sim);
  schedule();
}

function sync() {
  motion = allowsMotion();
  wallieViews.forEach(refreshWallie);
  wakeWallies([...wallieViews].map((view) => view.sim));
}

/** Start animating a mounted Wallie; returns the cleanup. Needs IntersectionObserver. */
export function addWallieView(view: WallieView) {
  if (observer === undefined) {
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        for (const view of wallieViews) {
          if (view.el !== entry.target) continue;
          // Another view may have moved the shared simulation meanwhile.
          if (!view.on) view.painted = null;
          view.on = entry.isIntersecting;
        }
      }
      schedule();
    });
    subscribeToMotionPreference(sync);
    document.addEventListener("visibilitychange", sync);
    motion = allowsMotion();
  }
  wallieViews.add(view);
  observer.observe(view.el);
  schedule();
  return () => {
    wallieViews.delete(view);
    observer!.unobserve(view.el);
    schedule();
  };
}
