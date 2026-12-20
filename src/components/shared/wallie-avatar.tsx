"use client";

import { type CSSProperties, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { startWallieAttention } from "./wallie-attention";
import {
  createWallieBotSim,
  settledWallieBot,
  type WallieBotSim,
  type WallieEyeScale,
} from "./wallie-bot-rig";
import {
  WALLIE_COLOR_VALUES,
  WALLIE_LOOK_SHAPES,
  type WallieColor,
  type WallieLook,
  type WallieLookShape,
} from "./wallie-looks";
import type { WallieNode } from "./wallie-loop";
import type { WallieGeometry, WallieMood } from "./wallie-rig";
import { Wallie, wallieParts } from "./wallie";

const {
  body: wallieBody,
  defs: wallieDefs,
  headShape: wallieHeadShape,
  screen: wallieScreen,
} = wallieParts;

const C = "currentColor";
const PING = "#f97316";
const round = (n: number) => Math.round(n * 100) / 100;

/** Head-only crop: height is this share of the width. */
export const WALLIE_HEAD_RATIO = 184 / 240;
const HEAD_VIEWBOX = "-120 -112 240 184";
const BODY_VIEWBOX = "0 -10 400 370";

function antennaParts(g: WallieGeometry, kind: WallieLookShape["antenna"]): WallieNode[] {
  if (kind === "none") return [];
  const { baseX, x, y, color, pingRadius, pingOpacity } = g.antenna;
  const sin = (x - baseX) / 34;
  const cos = -(y + 58) / 34;
  const stalk = { stroke: C, strokeWidth: 5, strokeLinecap: "round" };
  const ping = (cx: number, cy: number): WallieNode => [
    "circle",
    {
      cx: round(cx),
      cy: round(cy),
      r: pingRadius,
      stroke: PING,
      strokeWidth: 3,
      opacity: pingOpacity,
    },
  ];
  if (kind === "twin") {
    const tipY = round(-58 - cos * 26);
    const tipX = (side: -1 | 1) => round(baseX + side * 30 + sin * 26 + side * 8);
    const ballX = (side: -1 | 1) => round(baseX + side * 38 + sin * 26);
    return [
      ["line", { x1: baseX - 30, y1: -58, x2: tipX(-1), y2: tipY, ...stalk }],
      ["line", { x1: baseX + 30, y1: -58, x2: tipX(1), y2: tipY, ...stalk }],
      ping(ballX(1), tipY),
      ["circle", { cx: ballX(-1), cy: tipY, r: 6.5, fill: color }],
      ["circle", { cx: ballX(1), cy: tipY, r: 6.5, fill: color }],
    ];
  }
  if (kind === "bolt") {
    const at = (k: number, o: number) =>
      `${round(baseX + sin * 34 * k + cos * o)} ${round(-58 - cos * 34 * k + sin * o)}`;
    return [
      [
        "path",
        {
          d: `M${at(0, 0)} L${at(0.42, 8)} L${at(0.58, -8)} L${at(1, 0)}`,
          ...stalk,
          strokeLinejoin: "round",
        },
      ],
      ping(x, y),
      [
        "path",
        {
          d: "M0 -11 3 -3 11 0 3 3 0 11 -3 3 -11 0 -3 -3Z",
          transform: `translate(${x} ${y})`,
          fill: color,
        },
      ],
    ];
  }
  return [
    ["line", { x1: baseX, y1: -58, x2: x, y2: y, ...stalk }],
    ping(x, y),
    kind === "ring"
      ? ["circle", { cx: x, cy: y, r: 9, stroke: color, strokeWidth: 5 }]
      : ["circle", { cx: x, cy: y, r: 8, fill: color }],
  ];
}

function earParts(g: WallieGeometry, kind: WallieLookShape["ears"]): WallieNode[] {
  const { leftX, leftWidth, rightX, rightWidth } = g.ears;
  if (kind === "none") return [];
  if (kind === "round") {
    return [
      ["ellipse", { cx: round(leftX + 8), cy: 0, rx: round(leftWidth * 1.15), ry: 22, fill: C }],
      ["ellipse", { cx: round(rightX + 4), cy: 0, rx: round(rightWidth * 1.15), ry: 22, fill: C }],
    ];
  }
  return [
    ["rect", { x: leftX, y: -24, width: leftWidth, height: 48, rx: 6, fill: C }],
    ["rect", { x: rightX, y: -24, width: rightWidth, height: 48, rx: 6, fill: C }],
  ];
}

const screenRadius = (shape: WallieLookShape) => Math.max(8, shape.radius - 6);

function lookHead(g: WallieGeometry, id: string, shape: WallieLookShape, small: boolean) {
  return [
    ...antennaParts(g, shape.antenna),
    ...earParts(g, shape.ears),
    ...wallieHeadShape(id, shape.radius),
    // Small avatars get a thicker bezel so the bot's colour still reads.
    wallieScreen(g, id, screenRadius(shape), small ? " scale(0.86)" : ""),
  ];
}

/** The head alone; the body's squash and hop carry over so small avatars still bounce. */
function headOnly(g: WallieGeometry, id: string, shape: WallieLookShape): WallieNode[] {
  // The rig reports these only inside the full-body drawing: the head's position and tilt in its
  // transform, the squash in the body's height. Reading them back keeps the shared rig smaller.
  const [headX = 200, , tilt = 0] = g.headTransform.match(/-?[\d.]+/g)!.map(Number);
  const sq = g.body.height / 78;
  const sx = round(1 + (1 - sq) * 0.6);
  const sy = round(sq);
  const lift = round(Math.max(-16, g.jump * 0.16));
  return [
    wallieDefs(id, screenRadius(shape)),
    [
      "g",
      {
        transform: `translate(${round(headX - 200)} ${lift}) translate(0 62) scale(${sx} ${sy}) translate(0 -62)`,
      },
      [["g", { transform: `rotate(${tilt} 0 62)` }, lookHead(g, id, shape, true)]],
    ],
  ];
}

const shared = new Map<string, WallieBotSim>();

/** One simulation per key, so remounting an avatar (a list re-render) keeps its motion. */
function sharedSim(key: string, mood: WallieMood, eye: WallieEyeScale) {
  let sim = shared.get(key);
  if (!sim) {
    sim = createWallieBotSim(mood, eye);
    shared.set(key, sim);
    if (shared.size > 200) shared.delete(shared.keys().next().value!);
  }
  return sim;
}

export type WallieBotProps = {
  look?: WallieLook;
  mood?: WallieMood;
  /** Head only, for avatars; the full body otherwise. */
  head?: boolean;
  /** Stable identity for the motion: avatars with the same key share one simulation. */
  motionKey?: string;
  /** A second key `flashWallie` and `pokeWallie` match, such as the bot's id. */
  group?: string;
  /** Eyes follow the pointer and `wallieLookAt`. Default true. */
  attentive?: boolean;
  className?: string;
};

/** Wallie in one of the bot looks. Takes `currentColor` like `<Wallie>`; decorative. */
export function WallieBot({
  look = "classic",
  mood = "idle",
  head = false,
  motionKey,
  group,
  attentive = true,
  className,
}: WallieBotProps) {
  const shape = WALLIE_LOOK_SHAPES[look];
  const [ownSim] = useState(() => createWallieBotSim(mood, shape.eyeScale));
  const sim = motionKey ? sharedSim(motionKey, mood, shape.eyeScale) : ownSim;
  useEffect(startWallieAttention, []);
  return (
    <Wallie
      key={`${look}${head}`}
      mood={mood}
      className={className}
      sim={sim}
      viewBox={head ? HEAD_VIEWBOX : BODY_VIEWBOX}
      draw={(g, id) =>
        head
          ? headOnly(g, id, shape)
          : wallieBody(g, id, lookHead(g, id, shape, false), screenRadius(shape))
      }
      rest={(restMood) => settledWallieBot(restMood, shape.eyeScale)}
      extra={{ motionKey, group, attentive, eye: shape.eyeScale }}
    />
  );
}

export type WallieAvatarProps = Omit<WallieBotProps, "head"> & {
  color?: WallieColor;
  /** Width in pixels; the head is a little less tall than wide. */
  size?: number;
  /** Accessible name. Without one the avatar is decorative and hidden from assistive tech. */
  label?: string;
};

/** A bot's head as a small living avatar. */
export function WallieAvatar({
  color = "indigo",
  size = 32,
  label,
  className,
  ...bot
}: WallieAvatarProps) {
  const style: CSSProperties = {
    color: WALLIE_COLOR_VALUES[color],
    width: size,
    height: round(size * WALLIE_HEAD_RATIO),
  };
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-block shrink-0 align-middle leading-none", className)}
      style={style}
    >
      <WallieBot {...bot} head className="block size-full overflow-visible" />
    </span>
  );
}
