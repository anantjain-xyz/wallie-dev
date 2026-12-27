/**
 * Wallie's animation rig: poses, spring physics and SVG geometry, with no DOM access.
 * `wallie-loop.ts` steps it once per frame until it rests; the server renders `settledWallie()`. Bot-only
 * additions live in `wallie-bot-rig.ts` so routes that only show Wallie do not ship them.
 */

import { MOTION_SPRING } from "@/components/ui/motion";

/** The list lives in `wallie-looks.ts` (`WALLIE_MOODS`) so this module ships no copy of it. */
export type WallieMood =
  | "idle"
  | "hello"
  | "thinking"
  | "working"
  | "review"
  | "happy"
  | "concerned"
  | "sleeping";

export type WalliePose = {
  neck: number;
  hx: number;
  hy: number;
  tilt: number;
  turn: number;
  sq: number;
  ew: number;
  eh: number;
  lookX: number;
  lookY: number;
  lidTL: number;
  lidTR: number;
  lidAL: number;
  lidAR: number;
  lidB: number;
  curve: number;
  mw: number;
  open: number;
};

type Channel = keyof WalliePose;

/** Keep the order: `stepWallie` gives every channel from `ew` on the quick spring. */
const BASE: WalliePose = {
  neck: 26,
  hx: 0,
  hy: 0,
  tilt: 0,
  turn: 0,
  sq: 1,
  ew: 34,
  eh: 42,
  lookX: 0,
  lookY: 0,
  lidTL: 0,
  lidTR: 0,
  lidAL: 0,
  lidAR: 0,
  lidB: 0,
  curve: 0.5,
  mw: 11,
  open: 0,
};

const CHANNELS = Object.keys(BASE) as Channel[];

const POSES: Record<WallieMood, Partial<WalliePose>> = {
  idle: {},
  hello: { neck: 34, lidB: 0.62, curve: 1.1, mw: 15, open: 0.25 },
  thinking: {
    neck: 30,
    tilt: -7,
    lookX: -0.55,
    lookY: -0.75,
    lidTL: 0.32,
    lidTR: 0.1,
    lidAL: -8,
    lidAR: -6,
    curve: -0.15,
    mw: 7,
  },
  working: { neck: 20, hy: 4, lookY: 0.45, lidTL: 0.34, lidTR: 0.34, curve: 0, mw: 9 },
  review: { neck: 40, ew: 37, eh: 48, curve: 0.8, mw: 13, tilt: 5 },
  happy: { neck: 36, lidB: 0.72, curve: 1.3, mw: 17, open: 0.45 },
  concerned: {
    neck: 12,
    hy: 8,
    tilt: -6,
    lookY: 0.35,
    lidTL: 0.3,
    lidTR: 0.3,
    lidAL: -20,
    lidAR: 20,
    curve: -0.9,
    mw: 10,
    eh: 38,
  },
  sleeping: { neck: 8, hy: 10, tilt: 9, lookY: 0.4, lidTL: 1, lidTR: 1, curve: 0, mw: 5 },
};

/** Seconds between hops and the hop's launch speed in viewBox units per second. */
const HOPS: Partial<Record<WallieMood, readonly [number, number]>> = {
  happy: [1.6, 520],
  review: [2.8, 380],
  hello: [3.2, 240],
};

/**
 * Seconds after the last sign of life (a new mood, the pointer, a poke) that Wallie keeps
 * fidgeting, and the seconds it then takes to settle into its pose. After both it rests.
 */
const LIVELY_FOR = 3.5;
const SETTLE_FOR = 2;

export type WallieSim = {
  mood: WallieMood;
  /** Seconds since the last sign of life; set it to 0 to make Wallie lively again. */
  quiet: number;
  /** 1 while lively, easing to 0 as it settles and back when it wakes; scales breath and drift. */
  life: number;
  x: WalliePose;
  v: WalliePose;
  t: number;
  jump: number;
  jumpV: number;
  antenna: number;
  antennaV: number;
  blinkAt: number;
  nextBlink: number;
  glanceX: number;
  glanceY: number;
  nextGlance: number;
  nextHop: number;
  pendingHop: number;
  hopAt: number;
  random: () => number;
  /** Last word on each frame's target pose; bot avatars use it for looks and attention. */
  adjust?: (sim: WallieSim, target: WalliePose) => void;
};

function poseFor(mood: WallieMood): WalliePose {
  return { ...BASE, ...POSES[mood] };
}

export function createWallieSim(mood: WallieMood, random: () => number = Math.random): WallieSim {
  const v = { ...BASE };
  for (const channel of CHANNELS) v[channel] = 0;
  return {
    mood,
    quiet: 0,
    life: 1,
    x: poseFor(mood),
    v,
    t: 0,
    jump: 0,
    jumpV: 0,
    antenna: 0,
    antennaV: 0,
    blinkAt: -1,
    nextBlink: 1.2,
    glanceX: 0,
    glanceY: 0,
    nextGlance: 0.5,
    nextHop: 0.6,
    pendingHop: 0,
    hopAt: -9,
    random,
  };
}

/** Switch moods with a small anticipation squash and, for upbeat moods, a little hop. */
export function setWallieMood(sim: WallieSim, mood: WallieMood) {
  if (sim.mood === mood) return;
  sim.mood = mood;
  sim.quiet = 0;
  sim.v.sq -= 2.2;
  sim.antennaV += 140;
  if (mood !== "sleeping" && mood !== "concerned" && sim.jump > -1) sim.jumpV = -170;
  sim.nextHop = sim.t + 0.5;
}

/** At rest a frame would draw what the last one drew, so the loop can skip it. */
export function wallieRests(sim: WallieSim) {
  return sim.quiet >= LIVELY_FOR + SETTLE_FOR;
}

/**
 * A sign of life from rest, awake only as long as it takes: a blink, or every other time a hop
 * from a Wallie that waits for a review.
 */
export function stirWallie(sim: WallieSim) {
  const hops = sim.mood === "review" && sim.random() < 0.5;
  sim.blinkAt = sim.t;
  if (hops) sim.pendingHop = sim.t + 0.09;
  sim.quiet = LIVELY_FOR + SETTLE_FOR - (hops ? 1.5 : 0.2);
}

function targets(sim: WallieSim): WalliePose {
  const { t, mood } = sim;
  const target = poseFor(mood);
  const lively = sim.quiet < LIVELY_FOR;
  if (lively && mood !== "sleeping") {
    target.lookX += sim.glanceX;
    target.lookY += sim.glanceY;
    target.turn = sim.glanceX * 0.7;
    target.hx = sim.glanceX * 4;
  }
  if (lively && mood === "hello" && t % 3.2 < 1.6) target.tilt += 10 * Math.sin(t * 7);
  if (mood === "thinking") {
    target.lookX += (Math.floor(t / 1.4) % 2) * 0.5;
    target.tilt += Math.sin(t * 0.9) * 3;
  }
  if (mood === "working") {
    target.lookX = Math.sin(t * 2.6) * 0.65;
    target.turn = Math.sin(t * 2.6) * 0.25;
  }
  if (lively && mood === "concerned") target.turn += Math.sin(t * 0.7) * 0.3;
  sim.adjust?.(sim, target);
  target.sq = 1 + Math.min(0.14, Math.abs(sim.jumpV) * 0.00028);
  return target;
}

/** Advance the simulation by `dt` seconds (clamped so a background tab cannot explode it). */
export function stepWallie(sim: WallieSim, dt: number) {
  const elapsed = Math.max(0, dt);
  dt = Math.min(1 / 30, elapsed);
  sim.t += dt;
  const { t, mood } = sim;
  // Fidgeting ends on the wall clock; settling follows the simulation, so slow frames finish it and
  // one long stall cannot skip it.
  if (mood === "working" || mood === "thinking") sim.quiet = 0;
  else if (sim.quiet < LIVELY_FOR) sim.quiet = Math.min(LIVELY_FOR, sim.quiet + elapsed);
  else sim.quiet += dt;
  sim.life = Math.max(0, Math.min(1, sim.life + (sim.quiet < LIVELY_FOR ? dt : -dt)));
  const target = targets(sim);
  CHANNELS.forEach((channel, index) => {
    // Everything from `ew` on (eyes, lids, mouth) is quick; head and body are slow.
    const fast = index > 5;
    // Squash keeps its own stiffer, bouncier spring; the rest share the app's motion springs.
    const spring = fast ? MOTION_SPRING.snappy : MOTION_SPRING.soft;
    const stiffness = channel === "sq" ? 300 : spring.stiffness;
    const damping = channel === "sq" ? 11 : spring.damping;
    sim.v[channel] +=
      (stiffness * (target[channel] - sim.x[channel]) - damping * sim.v[channel]) * dt;
    sim.x[channel] += sim.v[channel] * dt;
  });
  if (sim.jump < 0 || sim.jumpV < 0) {
    sim.jumpV += 2000 * dt;
    sim.jump += sim.jumpV * dt;
    if (sim.jump >= 0) {
      sim.v.sq -= Math.min(4.5, sim.jumpV * 0.008);
      sim.antennaV -= sim.jumpV * 0.25;
      sim.jump = 0;
      sim.jumpV = 0;
    }
  }
  sim.antennaV +=
    (-90 * sim.antenna - 4.5 * sim.antennaV - (sim.v.tilt * 6 + sim.v.hx * 4 + sim.v.turn * 60)) *
    dt;
  sim.antenna = Math.max(-38, Math.min(38, sim.antenna + sim.antennaV * dt));
  const lively = sim.quiet < LIVELY_FOR;
  if (lively && t > sim.nextBlink && mood !== "sleeping") {
    sim.blinkAt = t;
    sim.nextBlink = t + (sim.random() < 0.2 ? 0.26 : 2 + sim.random() * 3.5);
  }
  if (lively && t > sim.nextGlance) {
    const big = sim.random() < 0.25;
    sim.glanceX = (sim.random() - 0.5) * (big ? 1.2 : 0.4);
    sim.glanceY = (sim.random() - 0.5) * (big ? 0.6 : 0.25);
    sim.nextGlance = t + 0.6 + sim.random() * 2.2;
  }
  const hop = HOPS[mood];
  if (lively && hop && t > sim.nextHop) {
    sim.v.sq -= 3.2;
    sim.pendingHop = t + 0.09;
    sim.nextHop = t + hop[0];
  }
  if (sim.pendingHop && t > sim.pendingHop) {
    sim.jumpV = -(hop?.[1] ?? 300);
    sim.hopAt = t;
    sim.pendingHop = 0;
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

export type WallieEye = {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  lidX: number;
  lidY: number;
  lidTransform: string;
  lowerLidX: number;
  lowerLidY: number;
  lowerLidRadius: number;
  closedPath: string;
};

export type WallieGeometry = ReturnType<typeof wallieGeometry>;

/** Everything the SVG needs for one frame, in a 400×370 viewBox starting at y=-10. */
export function wallieGeometry(sim: WallieSim, still = false) {
  const { x, t, mood } = sim;
  const sleeping = mood === "sleeping";
  // Breathing, shivering and the review ping fade out while Wallie settles.
  const life = still ? 0 : sim.life;
  const breath = life * Math.sin(t * (sleeping ? 1.3 : 2.4)) * (sleeping ? 1 : 0.5);
  const sq = x.sq + breath * 0.012;
  const bodyHeight = 78 * sq;
  const bodyWidth = 150 * (1 + (1 - sq) * 0.8);
  const bodyX = 200 - bodyWidth / 2;
  const bodyY = 334 - bodyHeight;
  const neck = Math.max(4, x.neck + breath * 1.6);
  const neckTop = bodyY - neck;
  let headX = 200 + x.hx;
  if (mood === "concerned" && t % 3 < 0.35) headX += life * Math.sin(t * 60) * 1.6;
  const headY = neckTop - 62 + x.hy + (mood === "working" && !still ? Math.sin(t * 9) * 1.2 : 0);
  const blinkPhase = still ? -1 : (t - sim.blinkAt) / 0.075;
  const blink = blinkPhase >= 0 && blinkPhase <= 2 ? 1 - 0.92 * (1 - Math.abs(blinkPhase - 1)) : 1;

  const eye = (side: -1 | 1): WallieEye => {
    const lidTop = side < 0 ? x.lidTL : x.lidTR;
    const lidAngle = side < 0 ? x.lidAL : x.lidAR;
    const perspective = 1 - side * x.turn * 0.12;
    const width = x.ew * perspective;
    const fullHeight = x.eh * perspective;
    const height = Math.max(2, fullHeight * blink);
    const cx = side * (40 - Math.abs(x.turn) * 4) + x.turn * 12 + x.lookX * 14;
    const cy = -8 + x.lookY * 10;
    const edge = cy - fullHeight / 2 + Math.min(1, lidTop) * fullHeight;
    return {
      x: round(cx - width / 2),
      y: round(cy - height / 2),
      width: round(width),
      height: round(height),
      radius: round(Math.min(width, height) * 0.44),
      lidX: round(cx - 55),
      lidY: round(edge - 90),
      lidTransform: `rotate(${round(lidAngle)} ${round(cx)} ${round(edge)})`,
      lowerLidX: round(cx),
      lowerLidY: round(cy + fullHeight / 2 + 32 - x.lidB * fullHeight * 0.78),
      lowerLidRadius: round(width * 0.95),
      closedPath: `M${round(cx - width / 2)} ${round(cy)} Q${round(cx)} ${round(cy + 11)} ${round(cx + width / 2)} ${round(cy)}`,
    };
  };

  const mouthX = x.turn * 10 + x.lookX * 6;
  const mouthY = 32 + x.lookY * 4;
  const antennaAngle = ((x.tilt * 0.3 + sim.antenna) * Math.PI) / 180;
  const antennaBaseX = -x.turn * 6;
  const antennaX = antennaBaseX + Math.sin(antennaAngle) * 34;
  const antennaY = -58 - Math.cos(antennaAngle) * 34;
  const pingPhase = (t * 0.8) % 1;
  const working = mood === "working";
  const light = (index: number) =>
    working
      ? Math.floor(t * 6) % 3 === index
        ? "#a5b4fc"
        : "#2a2f45"
      : mood === "review"
        ? "#f97316"
        : mood === "concerned"
          ? index === 1
            ? "#fbbf24"
            : "#2a2f45"
          : sleeping
            ? "#2a2f45"
            : "#6ee7b7";
  const hopPhase = (t - sim.hopAt) / 0.8;
  const sparks =
    mood === "happy" && !still
      ? (
          [
            [-1, -0.6],
            [1, -0.7],
            [-1.1, 0.2],
            [1.1, 0.25],
            [0, -1.1],
          ] as const
        ).map(([dx, dy], index) => {
          const p = Math.max(0, Math.min(1, hopPhase - index * 0.05));
          const scale = p > 0 && p < 1 ? Math.sin(p * Math.PI) * 1.4 : 0;
          const radius = 120 + p * 30;
          return {
            transform: `translate(${round(headX + dx * radius)} ${round(headY + dy * radius * 0.8)}) scale(${round(scale)}) rotate(${round(p * 90)})`,
            opacity: scale > 0 ? 1 : 0,
          };
        })
      : [];
  const thinkingDots = [0, 1, 2].map((index) => ({
    cx: round(headX + 98 + index * 16),
    cy: round(headY - 62 - index * 13),
    r: 4 + index * 1.6,
    opacity:
      mood !== "thinking"
        ? 0
        : still
          ? 0.4 + index * 0.3
          : round(0.25 + 0.75 * Math.max(0, Math.sin(t * 5 - index * 0.9))),
  }));
  const sleepZs = [0, 1, 2].map((index) => {
    // The drifting trail fades out, then the resting trail fades in where every nap ends.
    const drifts = life > 0.5;
    const p = drifts ? (t * 0.33 + index / 3) % 1 : 0.25 + index * 0.25;
    return {
      x: round(headX + 92 + p * 40),
      y: round(headY - 50 - p * 76),
      size: round(14 + p * 16),
      opacity: sleeping
        ? round(Math.abs(2 * life - 1) * (drifts ? Math.sin(p * Math.PI) : 0.9))
        : 0,
    };
  });
  const closed = Math.max(0, Math.min(1, (Math.min(x.lidTL, x.lidTR) - 0.82) / 0.15));

  return {
    jump: round(sim.jump),
    shadowRadius: round(78 * (1 - Math.min(0.45, -sim.jump / 260))),
    shadowOpacity: round(0.18 * (1 - Math.min(0.5, -sim.jump / 300))),
    body: { x: round(bodyX), y: round(bodyY), width: round(bodyWidth), height: round(bodyHeight) },
    panel: { y: round(bodyY + 20 * sq), height: round(24 * sq), lightY: round(bodyY + 32 * sq) },
    lights: [light(0), light(1), light(2)] as const,
    neck: {
      top: round(neckTop),
      upperHeight: round(neck + 6),
      lowerY: round(bodyY - Math.min(neck, 10) - 2),
      lowerHeight: round(Math.min(neck, 10) + 8),
    },
    headTransform: `translate(${round(headX)} ${round(headY)}) rotate(${round(x.tilt)} 0 62)`,
    screenShift: round(x.turn * 5),
    ears: {
      leftX: round(-112 - x.turn * 3),
      leftWidth: round(12 * (1 + x.turn * 0.4)),
      rightX: round(100 - x.turn * 3),
      rightWidth: round(12 * (1 - x.turn * 0.4)),
    },
    antenna: {
      baseX: round(antennaBaseX),
      x: round(antennaX),
      y: round(antennaY),
      color:
        mood === "review"
          ? "#f97316"
          : working && !still
            ? Math.sin(t * 8) > 0
              ? "#c7d2fe"
              : "#818cf8"
            : "#c7d2fe",
      pingRadius: round(8 + pingPhase * 18),
      pingOpacity: mood === "review" ? round(life * (1 - pingPhase)) : 0,
    },
    eyes: [eye(-1), eye(1)] as const,
    closedOpacity: round(closed),
    mouth: {
      path: `M${round(mouthX - x.mw)} ${round(mouthY)} Q${round(mouthX)} ${round(mouthY + x.curve * 12)} ${round(mouthX + x.mw)} ${round(mouthY)}`,
      x: round(mouthX),
      y: round(mouthY + 3),
      openWidth: round(Math.max(0.1, x.mw * 0.55)),
      openHeight: round(Math.max(0.1, x.open * 9)),
      openOpacity: x.open > 0.06 ? 1 : 0,
    },
    thinkingDots,
    sleepZs,
    sparks,
  };
}

/** A mood's resting pose, for the server render and reduced motion. */
export function settledWallie(mood: WallieMood) {
  return wallieGeometry(
    createWallieSim(mood, () => 0.5),
    true,
  );
}
