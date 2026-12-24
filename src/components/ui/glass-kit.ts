import { COHESION } from "@/components/liquid-glass/engine";

// The kit's own switch. Buttons in a sticky bar would otherwise melt into the ones scrolling under it.
COHESION.on = false;

/** The lazily loaded half of `glass.tsx`. Import it only through there. */
export { GlassCard } from "@/components/liquid-glass/glass-card";
export { GlassLayer } from "@/components/liquid-glass/glass-layer";
export { GlassLens } from "@/components/liquid-glass/glass-lens";
