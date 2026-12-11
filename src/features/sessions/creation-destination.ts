"use client";

import { useEffect, useState } from "react";

import {
  loadSessionCreationFactoriesFromClient,
  type SessionCreationFactory,
} from "@/features/sessions/client";

export type SessionCreationScope =
  | { kind: "factory"; factory: SessionCreationFactory }
  | { kind: "pinned"; factory: SessionCreationFactory }
  | { kind: "all" }
  | { kind: "unavailable" };

function factoriesSignature(factories: readonly SessionCreationFactory[] | undefined) {
  if (!factories) return null;
  return JSON.stringify(factories.map(({ id, name }) => [id, name]));
}

function normalizeFactories(factories: readonly SessionCreationFactory[]) {
  return [...factories]
    .map(({ id, name }) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

function areFactoryListsEqual(
  left: readonly SessionCreationFactory[],
  right: readonly SessionCreationFactory[],
) {
  return (
    left.length === right.length &&
    left.every(({ id, name }, index) => id === right[index]?.id && name === right[index]?.name)
  );
}

export function useSessionCreationDestination(
  scope: SessionCreationScope,
  open: boolean,
  workspaceId: string,
  contextKey?: string,
  initialFactories?: readonly SessionCreationFactory[],
  /** Factory a restored draft was submitted to; seeds the choice on mount only. */
  initialChoice?: string,
) {
  const editable = scope.kind !== "pinned";
  const seedId = scope.kind === "factory" ? scope.factory.id.toLowerCase() : undefined;
  const choiceContext = JSON.stringify([contextKey, scope.kind, seedId]);
  const loading = editable && open;
  const initialSignature = factoriesSignature(initialFactories);
  const normalizedInitial = initialFactories ? normalizeFactories(initialFactories) : null;
  const [state, setState] = useState<{
    error: string | null;
    factories: SessionCreationFactory[] | null;
    initialSignature: string | null;
    // Identifies the refresh whose outcome the current data reflects. A new
    // trigger value means a refresh is in flight, so stale errors stay hidden.
    settledTrigger: string | null;
  }>(() => ({
    error: null,
    factories: normalizedInitial,
    initialSignature,
    settledTrigger: null,
  }));
  if (state.initialSignature !== initialSignature) {
    setState((current) => ({
      ...current,
      error: null,
      // Adopt a fresher shell baseline, but never regress a loaded catalog to null.
      factories: normalizedInitial ?? current.factories,
      initialSignature,
    }));
  }
  const [choice, setChoice] = useState(() => initialChoice?.toLowerCase());
  const [revision, setRevision] = useState(0);
  const [previous, setPrevious] = useState({ choiceContext, loading });
  if (previous.choiceContext !== choiceContext || previous.loading !== loading) {
    setPrevious({ choiceContext, loading });
    if (previous.choiceContext !== choiceContext) setChoice(undefined);
    if (loading) setRevision((value) => value + 1);
  }
  const factories = state.factories;
  const refreshTrigger = JSON.stringify([
    choiceContext,
    initialSignature,
    loading,
    revision,
    workspaceId,
  ]);

  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    void loadSessionCreationFactoriesFromClient({ workspaceId, signal: controller.signal }).then(
      (factories) => {
        if (controller.signal.aborted) return;
        setState((current) => {
          const next = normalizeFactories(factories);
          const changed =
            current.factories === null || !areFactoryListsEqual(current.factories, next);
          return {
            ...current,
            error: null,
            factories: changed ? next : current.factories,
            settledTrigger: refreshTrigger,
          };
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState((current) => ({
          ...current,
          // Keep usable optimistic or previously loaded factories during a failed
          // refresh. An empty list cannot support creation, so surface the failure
          // there to keep the retry action reachable.
          error:
            current.factories === null || current.factories.length === 0
              ? error instanceof Error
                ? error.message
                : "Couldn’t load factories."
              : null,
          settledTrigger: refreshTrigger,
        }));
      },
    );
    return () => controller.abort();
  }, [loading, refreshTrigger, workspaceId]);

  const selectedId =
    choice ??
    seedId ??
    (scope.kind === "all" && factories?.length === 1 ? factories[0].id.toLowerCase() : undefined);
  const factory =
    scope.kind === "pinned"
      ? scope.factory
      : factories?.find(({ id }) => id.toLowerCase() === selectedId);
  const error = state.settledTrigger === refreshTrigger ? state.error : null;
  const factoriesSupportCreation = factories !== null && factories.length > 0;

  return {
    catalogReady: !editable || factories !== null,
    choose(id: string) {
      if (factories?.some((factory) => factory.id === id)) {
        setChoice(id.toLowerCase());
      }
    },
    editable,
    error: factoriesSupportCreation ? null : error,
    factories,
    factory,
    isLoading: editable && factories === null && !error,
    isRefreshing: loading && factories !== null && state.settledTrigger !== refreshTrigger,
    reload() {
      setRevision((value) => value + 1);
    },
    unavailable: !factory && (scope.kind === "unavailable" || Boolean(selectedId)),
  };
}
