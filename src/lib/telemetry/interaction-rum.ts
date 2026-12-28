"use client";

import { isProductionTelemetryEnabled } from "@/lib/telemetry/environment";
import type { SafeRouteTemplate } from "@/lib/telemetry/privacy";

export const INTERACTION_SAMPLE_RATE = 0.1;
export const INTERACTION_EVENT_NAME = "wallie_interaction";

const SAMPLE_STORAGE_KEY = "wallie-interaction-rum-sampled-v1";
const MAX_DURATION_MS = 300_000;

export const interactionActions = [
  "pipeline_to_sessions",
  "sessions_to_detail",
  "open_create_dialog",
  "approve",
  "reject",
] as const;

export type InteractionAction = (typeof interactionActions)[number];
export type InteractionOutcome = "error" | "success";
export type DeviceClass = "desktop" | "mobile" | "tablet";
export type InteractionPayload = Readonly<{
  action_name: InteractionAction;
  device_class: DeviceClass;
  duration_ms: number;
  outcome: InteractionOutcome;
  route_from: SafeRouteTemplate;
  route_to: SafeRouteTemplate;
}>;

type NavigationClick = Readonly<{
  altKey: boolean;
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}>;

type PendingInteraction = Readonly<{
  routeFrom: SafeRouteTemplate;
  routeTo: SafeRouteTemplate;
  startedAt: number;
}>;

const pendingInteractions = new Map<InteractionAction, PendingInteraction>();

export function isUnmodifiedPrimaryClick(event: NavigationClick) {
  return event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export function classifyDevice(width: number): DeviceClass {
  if (width < 768) return "mobile";
  if (width < 1024) return "tablet";
  return "desktop";
}

export function chooseSessionSample(
  storage: Pick<Storage, "getItem" | "setItem">,
  random: () => number,
) {
  const stored = storage.getItem(SAMPLE_STORAGE_KEY);
  if (stored === "1") return true;
  if (stored === "0") return false;

  const sampled = random() < INTERACTION_SAMPLE_RATE;
  storage.setItem(SAMPLE_STORAGE_KEY, sampled ? "1" : "0");
  return sampled;
}

export function buildInteractionPayload(input: {
  action: InteractionAction;
  durationMs: number;
  outcome: InteractionOutcome;
  routeFrom: SafeRouteTemplate;
  routeTo: SafeRouteTemplate;
  viewportWidth: number;
}): InteractionPayload {
  return {
    action_name: input.action,
    device_class: classifyDevice(input.viewportWidth),
    duration_ms: Math.min(MAX_DURATION_MS, Math.max(0, Math.round(input.durationMs))),
    outcome: input.outcome,
    route_from: input.routeFrom,
    route_to: input.routeTo,
  };
}

function browserRandom() {
  const value = new Uint32Array(1);
  window.crypto.getRandomValues(value);
  return value[0]! / 2 ** 32;
}

function shouldEmitInteraction() {
  if (!isProductionTelemetryEnabled()) return false;

  try {
    return chooseSessionSample(window.sessionStorage, browserRandom);
  } catch {
    return false;
  }
}

function markName(action: InteractionAction, edge: "end" | "start") {
  return `wallie:${action}:${edge}`;
}

export function startInteraction(
  action: InteractionAction,
  routeFrom: SafeRouteTemplate,
  routeTo: SafeRouteTemplate = routeFrom,
) {
  pendingInteractions.set(action, {
    routeFrom,
    routeTo,
    startedAt: performance.now(),
  });
  performance.mark(markName(action, "start"));
}

export function finishInteraction(action: InteractionAction, outcome: InteractionOutcome) {
  const pending = pendingInteractions.get(action);
  if (!pending) return;
  pendingInteractions.delete(action);

  performance.mark(markName(action, "end"));
  performance.measure(`wallie:${action}`, markName(action, "start"), markName(action, "end"));

  const payload = buildInteractionPayload({
    action,
    durationMs: performance.now() - pending.startedAt,
    outcome,
    routeFrom: pending.routeFrom,
    routeTo: pending.routeTo,
    viewportWidth: window.innerWidth,
  });

  if (shouldEmitInteraction()) {
    void import("@vercel/analytics")
      .then(({ track }) => track(INTERACTION_EVENT_NAME, payload))
      .catch(() => {
        // Diagnostics must never interfere with the interaction.
      });
  }
}
