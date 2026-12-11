import type { ReactNode } from "react";

import { Wallie, type WallieMood } from "@/components/shared/wallie";
import { cn } from "@/lib/utils";

/**
 * Semantic keys for the small, decorative spot illustrations used inside
 * empty states. These are intentionally generic so a surface picks the one
 * that matches *why* it is empty rather than a specific page.
 */
export type EmptyStateIllustration =
  | "inbox-clear"
  | "sessions-idle"
  | "runs-idle"
  | "search-empty"
  | "page-end"
  | "blueprint"
  | "memory-notes"
  | "benchmarks"
  | "all-clear"
  | "archive-box"
  | "shield-idle"
  | "deliveries-idle";

export const EMPTY_STATE_ILLUSTRATION_KEYS = [
  "inbox-clear",
  "sessions-idle",
  "runs-idle",
  "search-empty",
  "page-end",
  "blueprint",
  "memory-notes",
  "benchmarks",
  "all-clear",
  "archive-box",
  "shield-idle",
  "deliveries-idle",
] as const satisfies readonly EmptyStateIllustration[];

const SURFACE = "fill-[var(--surface-sheet)]";
const SURFACE_STROKE = "stroke-[var(--border-strong)]";
const MUTED = "fill-[var(--control-muted)]";
const MUTED_STROKE = "stroke-[var(--border-strong)]";
const ACCENT = "fill-[var(--accent)]";
const ACCENT_SOFT = "fill-[var(--accent-soft)]";
const ACCENT_STROKE = "stroke-[var(--accent)]";
const SUCCESS_SOFT = "fill-[var(--success-soft)]";
const SUCCESS_STROKE = "stroke-[var(--success)]";

const strokeProps = {
  fill: "none",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  strokeWidth: 3,
};

/** A friendly little Wallie face: two dot eyes and a soft smile. */
function Face({ x = 60, y = 48, tone = ACCENT }: { x?: number; y?: number; tone?: string }) {
  return (
    <g>
      <circle className={tone} cx={x - 6} cy={y} r={2.6} />
      <circle className={tone} cx={x + 6} cy={y} r={2.6} />
      <path
        className={cn(ACCENT_STROKE)}
        d={`M${x - 6.5} ${y + 6} Q${x} ${y + 10.5} ${x + 6.5} ${y + 6}`}
        {...strokeProps}
        strokeWidth={2.4}
      />
    </g>
  );
}

function Sparkle({ x, y, scale = 1 }: { x: number; y: number; scale?: number }) {
  return (
    <path
      className={ACCENT}
      d={`M${x} ${y - 4 * scale} L${x + 1.4 * scale} ${y - 1.4 * scale} L${x + 4 * scale} ${y} L${x + 1.4 * scale} ${y + 1.4 * scale} L${x} ${y + 4 * scale} L${x - 1.4 * scale} ${y + 1.4 * scale} L${x - 4 * scale} ${y} L${x - 1.4 * scale} ${y - 1.4 * scale} Z`}
    />
  );
}

function Backdrop() {
  return <rect className={ACCENT_SOFT} height={84} rx={20} width={104} x={8} y={8} />;
}

function InboxClear() {
  return (
    <>
      <Backdrop />
      <rect
        className={cn(SURFACE, SURFACE_STROKE)}
        height={40}
        rx={8}
        strokeWidth={2.5}
        width={66}
        x={27}
        y={40}
      />
      <path
        className={cn(MUTED_STROKE)}
        d="M27 58 L41 58 L45 65 L75 65 L79 58 L93 58"
        {...strokeProps}
        strokeWidth={2.5}
      />
      <rect className={MUTED} height={5} rx={2.5} width={34} x={43} y={72} />
      <Face x={60} y={50} />
      <Sparkle x={92} y={28} scale={0.9} />
    </>
  );
}

function SessionsIdle() {
  return (
    <>
      <Backdrop />
      <rect
        className={cn(SURFACE, SURFACE_STROKE)}
        height={52}
        rx={8}
        strokeWidth={2.5}
        width={68}
        x={22}
        y={26}
      />
      <rect className={MUTED} height={6} rx={3} width={38} x={32} y={38} />
      <rect className={MUTED} height={5} rx={2.5} width={48} x={32} y={50} />
      <rect className={ACCENT} height={8} rx={4} width={26} x={32} y={60} />
      <circle className={cn(ACCENT_SOFT, ACCENT_STROKE)} cx={82} cy={66} r={9} strokeWidth={2.5} />
      <path
        className={ACCENT_STROKE}
        d="M82 61 L82 66 L85.5 68"
        {...strokeProps}
        strokeWidth={2.2}
      />
    </>
  );
}

function RunsIdle() {
  return (
    <>
      <Backdrop />
      <path
        className={cn(MUTED_STROKE)}
        d="M24 66 H96"
        {...strokeProps}
        strokeDasharray="2 8"
        strokeWidth={2.5}
      />
      <circle className={cn(MUTED, MUTED_STROKE)} cx={36} cy={66} r={7} strokeWidth={2.5} />
      <circle className={cn(ACCENT_SOFT, ACCENT_STROKE)} cx={60} cy={66} r={9} strokeWidth={2.5} />
      <path
        className={ACCENT_STROKE}
        d="M60 60.5 L60 66 L64 69"
        {...strokeProps}
        strokeWidth={2.2}
      />
      <circle className={cn(MUTED, MUTED_STROKE)} cx={84} cy={66} r={7} strokeWidth={2.5} />
      <rect className={MUTED} height={5} rx={2.5} width={40} x={40} y={32} />
    </>
  );
}

function SearchEmpty() {
  return (
    <>
      <Backdrop />
      <rect className={MUTED} height={5} rx={2.5} width={44} x={24} y={30} />
      <rect className={MUTED} height={5} rx={2.5} width={34} x={24} y={42} />
      <rect className={MUTED} height={5} rx={2.5} width={40} x={24} y={54} />
      <circle className={cn(SURFACE, ACCENT_STROKE)} cx={68} cy={56} r={18} strokeWidth={3.5} />
      <path className={ACCENT_STROKE} d="M81 69 L94 82" {...strokeProps} strokeWidth={4.5} />
      <Face x={68} y={54} />
    </>
  );
}

function PageEnd() {
  return (
    <>
      <Backdrop />
      <path className={cn(MUTED_STROKE)} d="M84 22 V78" {...strokeProps} strokeWidth={2.5} />
      <path className={ACCENT} d="M84 24 L102 32 L84 40 Z" />
      <rect className={MUTED} height={5} rx={2.5} width={40} x={22} y={36} />
      <rect className={MUTED} height={5} rx={2.5} width={32} x={22} y={48} />
      <rect className={MUTED} height={5} rx={2.5} width={38} x={22} y={60} />
    </>
  );
}

function Blueprint() {
  return (
    <>
      <Backdrop />
      <rect
        className={cn(SURFACE, SURFACE_STROKE)}
        height={46}
        rx={6}
        strokeWidth={2.5}
        width={56}
        x={18}
        y={28}
      />
      <path
        className={cn(MUTED_STROKE)}
        d="M58 28 V74 M18 50 H74 M40 28 V74"
        {...strokeProps}
        strokeWidth={1.6}
      />
      <circle className={cn(ACCENT_SOFT, ACCENT_STROKE)} cx={84} cy={40} r={11} strokeWidth={2.5} />
      <circle className={ACCENT} cx={84} cy={40} r={3.5} />
      <path className={ACCENT_STROKE} d="M84 51 V60 H74" {...strokeProps} strokeWidth={2.5} />
      <Sparkle x={30} y={20} scale={0.75} />
    </>
  );
}

function MemoryNotes() {
  return (
    <>
      <Backdrop />
      <rect
        className={cn(SURFACE, SURFACE_STROKE)}
        height={50}
        rx={7}
        strokeWidth={2.5}
        width={62}
        x={22}
        y={28}
      />
      <path className={cn(MUTED_STROKE)} d="M52 28 V78" {...strokeProps} strokeWidth={2} />
      <path
        className={cn(MUTED_STROKE)}
        d="M32 42 H45 M32 52 H45 M60 42 H74"
        {...strokeProps}
        strokeWidth={2.5}
      />
      <path
        className={ACCENT}
        d="M78 24 L82 32 L90 34 L84 40 L85 48 L78 43 L71 48 L72 40 L66 34 L74 32 Z"
      />
    </>
  );
}

function Benchmarks() {
  return (
    <>
      <Backdrop />
      <path className={cn(MUTED_STROKE)} d="M60 26 V78" {...strokeProps} strokeWidth={2.5} />
      <path className={cn(MUTED_STROKE)} d="M30 34 H90" {...strokeProps} strokeWidth={2.5} />
      <path
        className={cn(MUTED_STROKE)}
        d="M34 34 L28 50 H40 Z"
        {...strokeProps}
        strokeWidth={2.2}
      />
      <path
        className={cn(ACCENT_STROKE)}
        d="M86 34 L80 50 H92 Z"
        {...strokeProps}
        strokeWidth={2.2}
      />
      <rect className={ACCENT_SOFT} height={10} rx={3} width={40} x={40} y={62} />
      <rect className={MUTED} height={6} rx={3} width={24} x={48} y={38} />
    </>
  );
}

function AllClear() {
  return (
    <>
      <Backdrop />
      <circle className={cn(SURFACE, MUTED_STROKE)} cx={60} cy={52} r={24} strokeWidth={2.5} />
      <circle className={cn(ACCENT_SOFT)} cx={60} cy={52} r={14} />
      <path
        className={cn(SUCCESS_STROKE)}
        d="M52 52 L58 58 L70 44"
        {...strokeProps}
        strokeWidth={3.5}
      />
      <path
        className={cn(MUTED_STROKE)}
        d="M60 24 V18 M88 52 H94 M26 52 H32"
        {...strokeProps}
        strokeWidth={2.4}
      />
      <Sparkle x={86} y={26} scale={0.75} />
    </>
  );
}

function ArchiveBox() {
  return (
    <>
      <Backdrop />
      <rect
        className={cn(MUTED, MUTED_STROKE)}
        height={12}
        rx={3}
        strokeWidth={2.5}
        width={60}
        x={30}
        y={26}
      />
      <path
        className={cn(SURFACE, SURFACE_STROKE)}
        d="M34 38 H86 L82 76 A4 4 0 0 1 78 80 H42 A4 4 0 0 1 38 76 Z"
        strokeWidth={2.5}
      />
      <rect className={ACCENT} height={6} rx={3} width={20} x={50} y={48} />
      <path className={cn(MUTED_STROKE)} d="M50 64 H70" {...strokeProps} strokeWidth={2.5} />
    </>
  );
}

function ShieldIdle() {
  return (
    <>
      <Backdrop />
      <path
        className={cn(SURFACE, ACCENT_STROKE)}
        d="M60 22 L84 32 V52 C84 66 73 74 60 80 C47 74 36 66 36 52 V32 Z"
        strokeWidth={2.5}
      />
      <path className={cn(ACCENT_SOFT)} d="M60 30 L76 37 V52 C76 62 68 68 60 72 Z" />
      <rect className={ACCENT} height={5} rx={2.5} width={22} x={49} y={46} />
      <circle className={ACCENT} cx={60} cy={60} r={3} />
    </>
  );
}

function DeliveriesIdle() {
  return (
    <>
      <Backdrop />
      <rect
        className={cn(SURFACE, SURFACE_STROKE)}
        height={36}
        rx={6}
        strokeWidth={2.5}
        width={56}
        x={20}
        y={36}
      />
      <path
        className={cn(MUTED_STROKE)}
        d="M20 42 L48 60 L76 42"
        {...strokeProps}
        strokeWidth={2.5}
      />
      <path
        className={cn(ACCENT_STROKE)}
        d="M76 58 H96 M88 50 L96 58 L88 66"
        {...strokeProps}
        strokeWidth={3}
      />
      <circle
        className={cn(SUCCESS_SOFT, SUCCESS_STROKE)}
        cx={30}
        cy={28}
        r={5}
        strokeWidth={2.4}
      />
    </>
  );
}

const ILLUSTRATIONS: Record<EmptyStateIllustration, () => ReactNode> = {
  "all-clear": AllClear,
  "archive-box": ArchiveBox,
  benchmarks: Benchmarks,
  blueprint: Blueprint,
  "deliveries-idle": DeliveriesIdle,
  "inbox-clear": InboxClear,
  "memory-notes": MemoryNotes,
  "page-end": PageEnd,
  "runs-idle": RunsIdle,
  "search-empty": SearchEmpty,
  "sessions-idle": SessionsIdle,
  "shield-idle": ShieldIdle,
};

/**
 * A decorative, theme-aware spot illustration for an empty state. Renders a
 * token-styled inline SVG; the graphic is hidden from assistive tech because
 * the accompanying title and description carry the meaning.
 */
/** Empty states that mean "Wallie has nothing to do" show Wallie instead of a spot graphic. */
const WALLIE_ILLUSTRATIONS: Partial<Record<EmptyStateIllustration, WallieMood>> = {
  "sessions-idle": "sleeping",
  "runs-idle": "sleeping",
  "inbox-clear": "idle",
  "all-clear": "idle",
};

export function EmptyStateIllustrationGraphic({
  className,
  name,
  size = "default",
}: {
  className?: string;
  name: EmptyStateIllustration;
  size?: "default" | "compact";
}) {
  const mood = WALLIE_ILLUSTRATIONS[name];
  if (mood) {
    return (
      <Wallie
        mood={mood}
        className={cn(
          "empty-state-graphic shrink-0 overflow-visible text-accent",
          size === "compact" ? "h-[50px] w-[54px]" : "h-[74px] w-20",
          className,
        )}
      />
    );
  }
  const Body = ILLUSTRATIONS[name];
  const dimensions = size === "compact" ? { height: 42, width: 48 } : { height: 56, width: 64 };
  return (
    <svg
      aria-hidden="true"
      className={cn("empty-state-graphic shrink-0 overflow-visible", className)}
      focusable="false"
      height={dimensions.height}
      role="presentation"
      viewBox="0 0 120 100"
      width={dimensions.width}
    >
      <Body />
    </svg>
  );
}
