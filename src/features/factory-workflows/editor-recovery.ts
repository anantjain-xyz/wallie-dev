"use client";

import { useSyncExternalStore } from "react";

import type { WorkflowGraphDraft } from "./editor-graph";

export const emptyTemplateRoles = { foreman: "", implementation: "", support: "", reviewer: "" };
export type TemplateRoles = typeof emptyTemplateRoles;

export type DraftRecovery = {
  graph: WorkflowGraphDraft;
  roles: TemplateRoles;
  draftId: string | null;
  activationId: string | null;
  baseActivationId: string | null;
};

const recoveryEvent = "wallie-workflow-draft-recovery";

function subscribe(listener: () => void) {
  window.addEventListener(recoveryEvent, listener);
  return () => window.removeEventListener(recoveryEvent, listener);
}

function readStored(key: string) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function useStored(key: string) {
  return useSyncExternalStore(
    subscribe,
    () => readStored(key),
    () => null,
  );
}

function parseStored(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function isDraftRecovery(value: unknown): value is DraftRecovery {
  const copy = value as DraftRecovery | null;
  return (
    copy?.graph?.schemaVersion === 1 &&
    copy.graph.kind === "graph" &&
    Array.isArray(copy.graph.nodes) &&
    Array.isArray(copy.graph.edges) &&
    Array.isArray(copy.graph.grants) &&
    !!copy.roles
  );
}

function parseCopies(raw: string | null) {
  const copies = parseStored(raw);
  return Array.isArray(copies) ? copies.filter(isDraftRecovery) : [];
}

export function useWorkflowDraftRecovery(key: string) {
  const copy = parseStored(useStored(key));
  return isDraftRecovery(copy) ? copy : null;
}

/** Copies from earlier visits that the user hasn't restored or removed, oldest first. */
export function useEarlierWorkflowDraftRecoveries(key: string) {
  return parseCopies(useStored(key));
}

/**
 * Move an earlier visit's copy out of the working slot before new edits take it.
 * Returns false if the tab can't store it, so the caller leaves the slot alone.
 */
export function keepEarlierWorkflowDraftRecovery(workingKey: string, earlierKey: string) {
  const copy = parseStored(readStored(workingKey));
  if (!isDraftRecovery(copy)) return true;
  return writeWorkflowDraftRecovery(
    earlierKey,
    JSON.stringify([...parseCopies(readStored(earlierKey)), copy]),
  );
}

export function removeEarlierWorkflowDraftRecovery(earlierKey: string, index: number) {
  const copies = parseCopies(readStored(earlierKey)).filter((_, position) => position !== index);
  writeWorkflowDraftRecovery(earlierKey, copies.length ? JSON.stringify(copies) : null);
}

export function writeWorkflowDraftRecovery(key: string, value: string | null) {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
    window.dispatchEvent(new Event(recoveryEvent));
    return true;
  } catch {
    return false;
  }
}
