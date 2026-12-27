/**
 * What bot avatars pay attention to. One pointer listener gives every attentive avatar a focus
 * point that fades 3.5 s after the pointer stops; `wallieLookAt` points them at something else
 * (the composer caret). `flashWallie` shows a mood for a moment and `pokeWallie` plays the hover
 * reaction. An avatar also reacts when the pointer enters its nearest `data-wallie-poke` host.
 */

import {
  attendWallie,
  pokeWallieSim,
  type WallieBotSim,
  type WallieEyeScale,
} from "./wallie-bot-rig";
import { type WallieView, wakeWallies, wallieHooks, wallieViews } from "./wallie-loop";
import type { WallieMood } from "./wallie-rig";

/** Spread onto the element whose hover should make the avatars inside it react. */
export const WALLIE_POKE_HOST = { "data-wallie-poke": "" } as const;

const FOCUS_MS = 3500;
/** Frames between re-reading an avatar's position. */
const MEASURE_EVERY = 12;

export type WallieBotView = WallieView & {
  motionKey?: string;
  group?: string;
  attentive?: boolean;
  eye?: WallieEyeScale;
  cx?: number;
  cy?: number;
  measuredAt?: number;
};

const focus = { x: 0, y: 0, t: -Infinity };
const flashes = new Map<string, { mood: WallieMood; until: number }>();
let frameCount = 0;

function* botViews(match?: string) {
  for (const view of wallieViews as Set<WallieBotView>) {
    if (!("attentive" in view)) continue;
    if (match === undefined || view.motionKey === match || view.group === match) yield view;
  }
}

const simsOf = (views: WallieBotView[]) => new Set(views.map((view) => view.sim as WallieBotSim));

function poke(views: WallieBotView[]) {
  const sims = simsOf(views);
  sims.forEach(pokeWallieSim);
  wakeWallies(sims);
}

function frame(dt: number, now: number) {
  frameCount += 1;
  const attending = now - focus.t < FOCUS_MS;
  const done = new Set<WallieBotSim>();
  let index = 0;
  for (const view of botViews()) {
    index += 1;
    const flash = flashes.get(view.motionKey ?? "") ?? flashes.get(view.group ?? "");
    view.override = flash && flash.until > now ? flash.mood : undefined;
    const sim = view.sim as WallieBotSim;
    if (view.override) sim.quiet = 0;
    if (!view.on || done.has(sim)) continue;
    done.add(sim);
    if (view.eye) sim.eye = view.eye;
    let offset = null;
    if (attending && view.attentive) {
      // Reads only, before this frame writes anything, and staggered across avatars.
      if (view.measuredAt === undefined || (frameCount + index) % MEASURE_EVERY === 0) {
        const box = view.el.getBoundingClientRect();
        view.cx = box.left + box.width / 2;
        view.cy = box.top + box.height / 2;
        view.measuredAt = frameCount;
      }
      offset = { x: focus.x - view.cx!, y: focus.y - view.cy! };
    }
    attendWallie(sim, offset, dt);
  }
  for (const [key, flash] of flashes) if (flash.until <= now) flashes.delete(key);
}

/** Point every attentive avatar at a viewport position, such as the text caret. */
export function wallieLookAt(x: number, y: number) {
  focus.x = x;
  focus.y = y;
  focus.t = performance.now();
  wakeWallies(simsOf([...botViews()].filter((view) => view.on && view.attentive)));
}

/** Show `mood` for `ms` on every avatar whose `motionKey` or `group` is `key`. */
export function flashWallie(key: string, mood: WallieMood, ms = 1600) {
  flashes.set(key, { mood, until: performance.now() + ms });
  wakeWallies(simsOf([...botViews(key)]));
}

/** Play the hover reaction on every avatar whose `motionKey` or `group` is `key`. */
export function pokeWallie(key: string) {
  poke([...botViews(key)]);
}

let started = false;

/** Install the shared listeners once; avatars call this when they mount. */
export function startWallieAttention() {
  if (started) return;
  started = true;
  wallieHooks.frame = frame;
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "touch") wallieLookAt(event.clientX, event.clientY);
    },
    { passive: true },
  );
  document.addEventListener("pointerover", (event) => {
    const host = (event.target as Element).closest?.("[data-wallie-poke]");
    if (!host || host.contains(event.relatedTarget as Node | null)) return;
    poke([...botViews()].filter((view) => host.contains(view.el)));
  });
}
