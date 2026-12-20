/**
 * Additions to Wallie's rig for bot avatars, kept out of `wallie-rig.ts` so routes that only show
 * Wallie do not ship them: per-look eye proportions, attention (eyes and head follow a point),
 * the hover poke, and a calmer "review" hop. Pure and deterministic like the rig itself.
 */

import {
  createWallieSim,
  type WallieMood,
  type WalliePose,
  type WallieSim,
  wallieGeometry,
} from "./wallie-rig";

export type WallieEyeScale = readonly [width: number, height: number];

export type WallieBotSim = WallieSim & {
  eye: WallieEyeScale;
  /** 0 to 1: how much the focus point has the bot's eye. */
  attn: number;
  /** Direction to the focus point, each -1 to 1. */
  ax: number;
  ay: number;
  moodAt: number;
  seenMood: WallieMood;
};

/** Seconds a bot hops at the normal rate after starting to wait for review, then the slow interval. */
export const REVIEW_SETTLE_AFTER = 6;
export const REVIEW_SETTLED_INTERVAL = 11;

/** Pixels from the avatar's centre at which the eyes reach the edge of the screen. */
const ATTENTION_REACH = 90;

const attends = (mood: WallieMood) =>
  mood !== "sleeping" && mood !== "working" && mood !== "thinking";

function adjust(sim: WallieSim, target: WalliePose) {
  const bot = sim as WallieBotSim;
  if (bot.seenMood !== sim.mood) {
    bot.seenMood = sim.mood;
    bot.moodAt = sim.t;
  }
  // A hop was just scheduled: after the first few seconds of waiting, space the next one out.
  if (sim.mood === "review" && sim.pendingHop && sim.t - bot.moodAt > REVIEW_SETTLE_AFTER) {
    sim.nextHop = sim.pendingHop + REVIEW_SETTLED_INTERVAL - 0.09;
  }
  target.ew *= bot.eye[0];
  target.eh *= bot.eye[1];
  const k = bot.attn;
  if (k > 0 && attends(sim.mood)) {
    target.lookX += (bot.ax * 0.95 - target.lookX) * k;
    target.lookY += (bot.ay * 0.9 - target.lookY) * k;
    target.turn += (bot.ax * 0.75 - target.turn) * k;
    target.hx += (bot.ax * 5 - target.hx) * k;
    target.tilt += bot.ax * 3 * k;
  }
}

/**
 * A simulation for a bot avatar. It starts at a random point in its cycles so a list of bots
 * does not breathe and blink in step.
 */
export function createWallieBotSim(
  mood: WallieMood,
  eye: WallieEyeScale = [1, 1],
  random: () => number = Math.random,
): WallieBotSim {
  const sim = createWallieSim(mood, random);
  const t = random() * 3;
  sim.x.ew *= eye[0];
  sim.x.eh *= eye[1];
  return Object.assign(sim, {
    t,
    nextBlink: t + 1.2 + random() * 2,
    nextGlance: t + 0.5,
    nextHop: t + 0.6,
    eye,
    attn: 0,
    ax: 0,
    ay: 0,
    moodAt: t,
    seenMood: mood,
    adjust,
  });
}

/**
 * Ease attention toward a focus point given as a pixel offset from the avatar's centre, or away
 * when there is none. Sleeping, working and thinking bots ignore it.
 */
export function attendWallie(
  sim: WallieBotSim,
  offset: { x: number; y: number } | null,
  dt: number,
) {
  sim.attn += ((offset ? 1 : 0) - sim.attn) * Math.min(1, Math.max(0, dt) * 6);
  if (!offset) return;
  const distance = Math.hypot(offset.x, offset.y) || 1;
  const reach = Math.min(1, distance / ATTENTION_REACH);
  sim.ax = (offset.x / distance) * reach;
  sim.ay = (offset.y / distance) * reach;
}

/** The hover reaction: a squash, a small hop and a blink. A sleeping bot only stirs. */
export function pokeWallieSim(sim: WallieSim) {
  if (sim.mood === "sleeping") {
    sim.v.tilt -= 60;
    return;
  }
  sim.v.sq -= 2.6;
  sim.antennaV += 170;
  if (sim.jump > -1) sim.jumpV = -230;
  sim.blinkAt = sim.t;
}

/** A mood's resting pose with a look's eye proportions. */
export function settledWallieBot(mood: WallieMood, eye: WallieEyeScale = [1, 1]) {
  const sim = createWallieSim(mood, () => 0.5);
  sim.x.ew *= eye[0];
  sim.x.eh *= eye[1];
  return wallieGeometry(sim, true);
}
