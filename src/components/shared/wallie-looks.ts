import type { WallieMood } from "./wallie-rig";

/** Every mood, in the order the fixture gallery shows them. The record keeps the list complete. */
export const WALLIE_MOODS = Object.keys({
  idle: 1,
  hello: 1,
  thinking: 1,
  working: 1,
  review: 1,
  happy: 1,
  concerned: 1,
  sleeping: 1,
} satisfies Record<WallieMood, 1>) as WallieMood[];

/**
 * Looks and colours a bot can wear. The keys are stored with each bot and validated by the
 * backend, so add new ones here and there together; never rename one.
 */

export const WALLIE_LOOKS = ["classic", "scout", "boxy", "dot", "sparky", "visor"] as const;
export type WallieLook = (typeof WALLIE_LOOKS)[number];

export const WALLIE_COLORS = [
  "indigo",
  "orange",
  "teal",
  "amber",
  "pink",
  "green",
  "sky",
  "slate",
] as const;
export type WallieColor = (typeof WALLIE_COLORS)[number];

export type WallieLookShape = {
  antenna: "ball" | "twin" | "ring" | "bolt" | "none";
  ears: "bar" | "round" | "none";
  /** Corner radius of the 200×124 head. */
  radius: number;
  /** Eye width and height as multiples of Wallie's own eyes. */
  eyeScale: readonly [number, number];
};

/** Every look is the same rig; only the antenna, ears, head corners and eye proportions change. */
export const WALLIE_LOOK_SHAPES: Record<WallieLook, WallieLookShape> = {
  classic: { antenna: "ball", ears: "bar", radius: 42, eyeScale: [1, 1] },
  scout: { antenna: "twin", ears: "round", radius: 42, eyeScale: [1.1, 0.9] },
  boxy: { antenna: "ball", ears: "bar", radius: 16, eyeScale: [1.22, 0.72] },
  dot: { antenna: "ring", ears: "none", radius: 62, eyeScale: [0.78, 1.08] },
  sparky: { antenna: "bolt", ears: "round", radius: 30, eyeScale: [0.94, 1.06] },
  visor: { antenna: "none", ears: "bar", radius: 26, eyeScale: [1.5, 0.5] },
};

/**
 * CSS colour for each key. Indigo is the app accent, so the default bot looks like Wallie.
 * The others are custom properties in `globals.css` with lighter dark-theme values.
 */
export const WALLIE_COLOR_VALUES: Record<WallieColor, string> = {
  indigo: "var(--accent)",
  orange: "var(--wallie-orange)",
  teal: "var(--wallie-teal)",
  amber: "var(--wallie-amber)",
  pink: "var(--wallie-pink)",
  green: "var(--wallie-green)",
  sky: "var(--wallie-sky)",
  slate: "var(--wallie-slate)",
};
