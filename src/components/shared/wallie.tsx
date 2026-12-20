"use client";

import { createElement, type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { addWallieView, refreshWallie, type WallieNode, type WallieView } from "./wallie-loop";
import {
  createWallieSim,
  settledWallie,
  type WallieGeometry,
  type WallieMood,
  type WallieSim,
} from "./wallie-rig";

export type { WallieMood } from "./wallie-rig";

const SCREEN = "#12141d";
const EYE = "#e9ecff";
const C = "currentColor";
const SCREEN_BOX = { x: -94, y: -56, width: 188, height: 112 };

type Attributes = WallieNode[1];

/** Rounded stroke attributes. */
const stroke = (color: string, strokeWidth: number): Attributes => ({
  stroke: color,
  strokeWidth,
  strokeLinecap: "round",
});

/** A body-coloured rect and a second copy on top of it (shading or a darker tint). */
const shaded = (attributes: Attributes, over: Attributes): WallieNode[] => [
  ["rect", { ...attributes, fill: C }],
  ["rect", { ...attributes, ...over }],
];

/** The face screen's corner radius and an optional extra transform (bot avatars thicken the bezel). */
function wallieScreen(g: WallieGeometry, id: string, rx = 36, extra = ""): WallieNode {
  const { mouth } = g;
  return [
    "g",
    { transform: `translate(${g.screenShift} 0)${extra}` },
    [
      ["rect", { ...SCREEN_BOX, rx, fill: SCREEN }],
      [
        "g",
        { clipPath: `url(#${id}c)` },
        [
          ...g.eyes.flatMap((eye): WallieNode[] => [
            [
              "rect",
              {
                x: eye.x,
                y: eye.y,
                width: eye.width,
                height: eye.height,
                rx: eye.radius,
                fill: EYE,
              },
            ],
            [
              "rect",
              {
                x: eye.lidX,
                y: eye.lidY,
                width: 110,
                height: 90,
                fill: SCREEN,
                transform: eye.lidTransform,
              },
            ],
            [
              "ellipse",
              {
                cx: eye.lowerLidX,
                cy: eye.lowerLidY,
                rx: eye.lowerLidRadius,
                ry: 30,
                fill: SCREEN,
              },
            ],
            ["path", { d: eye.closedPath, ...stroke(EYE, 6), opacity: g.closedOpacity }],
          ]),
          ["path", { d: mouth.path, ...stroke(EYE, 5) }],
          [
            "ellipse",
            {
              cx: mouth.x,
              cy: mouth.y,
              rx: mouth.openWidth,
              ry: mouth.openHeight,
              fill: EYE,
              opacity: mouth.openOpacity,
            },
          ],
        ],
      ],
    ],
  ];
}

/** Gradient and screen clip, named after the instance so several Wallies can share a page. */
function wallieDefs(id: string, rx = 36): WallieNode {
  return [
    "defs",
    {},
    [
      [
        "linearGradient",
        { id: id + "s", x2: 0, y2: 1 },
        (
          [
            [0, "#fff", 0.22],
            [0.6, "#fff", 0],
            [1, "#000", 0.18],
          ] as const
        ).map(([offset, stopColor, stopOpacity]) => ["stop", { offset, stopColor, stopOpacity }]),
      ],
      ["clipPath", { id: id + "c" }, [["rect", { ...SCREEN_BOX, rx }]]],
    ],
  ];
}

const wallieHeadShape = (id: string, rx: number) =>
  shaded({ x: -100, y: -62, width: 200, height: 124, rx }, { fill: `url(#${id}s)` });

function classicHead(g: WallieGeometry, id: string): WallieNode[] {
  const { antenna, ears } = g;
  return [
    ["line", { x1: antenna.baseX, y1: -58, x2: antenna.x, y2: antenna.y, ...stroke(C, 5) }],
    [
      "circle",
      {
        cx: antenna.x,
        cy: antenna.y,
        r: antenna.pingRadius,
        ...stroke("#f97316", 3),
        opacity: antenna.pingOpacity,
      },
    ],
    ["circle", { cx: antenna.x, cy: antenna.y, r: 8, fill: antenna.color }],
    ["rect", { x: ears.leftX, y: -24, width: ears.leftWidth, height: 48, rx: 6, fill: C }],
    ["rect", { x: ears.rightX, y: -24, width: ears.rightWidth, height: 48, rx: 6, fill: C }],
    ...wallieHeadShape(id, 42),
    wallieScreen(g, id),
  ];
}

const SPARK_PATH =
  "M0 -10C1.4 -2.8 2.8 -1.4 10 0C2.8 1.4 1.4 2.8 0 10C-1.4 2.8 -2.8 1.4 -10 0C-2.8 -1.4 -1.4 -2.8 0 -10Z";

/** Full-body Wallie in a 400×370 viewBox starting at y=-10, around the given head parts. */
function wallieBody(g: WallieGeometry, id: string, head: WallieNode[], rx?: number): WallieNode[] {
  const { neck, panel } = g;
  return [
    wallieDefs(id, rx),
    [
      "ellipse",
      { cx: 200, cy: 346, rx: g.shadowRadius, ry: 9, fill: "#13161b", opacity: g.shadowOpacity },
    ],
    [
      "g",
      { transform: `translate(0 ${g.jump})` },
      [
        ...shaded(
          { x: 186, y: neck.lowerY, width: 28, height: neck.lowerHeight, rx: 6 },
          { fill: "#000", opacity: 0.4 },
        ),
        ...shaded(
          { x: 192, y: neck.top, width: 16, height: neck.upperHeight, rx: 5 },
          { fill: "#000", opacity: 0.2 },
        ),
        ...shaded({ ...g.body, rx: 26 }, { fill: `url(#${id}s)` }),
        ["rect", { x: 166, y: panel.y, width: 68, height: panel.height, rx: 9, fill: SCREEN }],
        ...g.lights.map(
          (fill, index): WallieNode => [
            "circle",
            { cx: 182 + index * 18, cy: panel.lightY, r: 4.5, fill },
          ],
        ),
        ["g", { transform: g.headTransform }, head],
        ...g.thinkingDots.map((dot): WallieNode => ["circle", { ...dot, fill: C }]),
        ...g.sleepZs.map(
          (z): WallieNode => [
            "text",
            { x: z.x, y: z.y, fontSize: z.size, fontWeight: 800, fill: C, opacity: z.opacity },
            ["z"],
          ],
        ),
        // Always five, so the element list keeps its shape; hidden ones are scaled to nothing.
        ...[0, 1, 2, 3, 4].map(
          (index): WallieNode => [
            "path",
            {
              d: SPARK_PATH,
              fill: "#f5a524",
              ...(g.sparks[index] ?? { transform: "scale(0)", opacity: 0 }),
            },
          ],
        ),
      ],
    ],
  ];
}

/** Building blocks for the bot looks in `wallie-avatar.tsx`. One export keeps this module small. */
export const wallieParts = {
  body: wallieBody,
  defs: wallieDefs,
  headShape: wallieHeadShape,
  screen: wallieScreen,
  stroke,
};

const classic = (g: WallieGeometry, id: string) => wallieBody(g, id, classicHead(g, id));

const toElement = (node: WallieNode | string, key: number): ReactNode =>
  typeof node === "string"
    ? node
    : createElement(node[0], { ...node[1], key }, node[2]?.map(toElement));

/** jsdom and very old browsers lack these; Wallie then holds its resting pose. */
const supportsRig = () =>
  typeof window.matchMedia === "function" &&
  typeof requestAnimationFrame === "function" &&
  typeof IntersectionObserver === "function";

export type WallieProps = { mood?: WallieMood; className?: string };

/** What bot avatars change about the drawing; see `wallie-avatar.tsx`. */
export type WallieDrawing = {
  draw?: (g: WallieGeometry, id: string) => WallieNode[];
  rest?: (mood: WallieMood) => WallieGeometry;
  viewBox?: string;
  /** Shared by every instance that passes the same object, so motion survives remounts. */
  sim?: WallieSim;
  /** Copied onto the loop's view each render, for `wallieHooks`. */
  extra?: object;
};

/**
 * Wallie, animated. Renders the mood's still pose on the server and under reduced motion; in the
 * browser one shared frame loop takes over while Wallie is on screen and the tab is visible.
 * Decorative: pair it with text that says what the mood means. The body takes `currentColor`.
 */
export function Wallie({
  mood = "idle",
  className,
  draw = classic,
  rest = settledWallie,
  viewBox = "0 -10 400 370",
  sim,
  extra,
}: WallieProps & WallieDrawing) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const svgRef = useRef<SVGSVGElement>(null);
  const viewRef = useRef<WallieView>(null);
  const ownSim = useRef<WallieSim>(null);

  useLayoutEffect(() => {
    if (!supportsRig()) return;
    const view = {
      el: svgRef.current!,
      sim: sim ?? (ownSim.current ??= createWallieSim(mood)),
      on: true,
    } as WallieView;
    viewRef.current = view;
    return addWallieView(view);
    // The effect below keeps the view current; restarting this one would reset the motion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sim]);

  // After every render, including the first.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view) {
      refreshWallie(
        Object.assign(view, extra, {
          mood,
          draw: (g: WallieGeometry) => draw(g, id),
          rest: () => rest(mood),
        }),
      );
    }
  });

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      className={className}
      data-wallie=""
      data-wallie-mood={mood}
      fill="none"
      viewBox={viewBox}
    >
      {draw(rest(mood), id).map(toElement)}
    </svg>
  );
}
