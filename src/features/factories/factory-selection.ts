export const FACTORY_QUERY_PARAM = "factory";

export type FactorySelectionOption = {
  id: string;
  canManage?: boolean;
  name: string;
  slug?: string;
  isDefault: boolean;
  status: "active" | "archived";
};

export function activeFactoryOptions(factories: readonly FactorySelectionOption[]) {
  return factories.filter(({ status }) => status === "active");
}

/** A factory's name, with its slug when another listed factory has the same name. */
export function factoryNameLabel(
  factory: FactorySelectionOption,
  options: readonly FactorySelectionOption[],
) {
  return factory.slug &&
    options.some((option) => option.id !== factory.id && option.name === factory.name)
    ? `${factory.name} · ${factory.slug}`
    : factory.name;
}

export type FactorySelection =
  | { kind: "factory"; factory: FactorySelectionOption }
  | { kind: "all" }
  | { kind: "unavailable" };

export function resolveFactorySelection(
  factories: readonly FactorySelectionOption[],
  value: string | string[] | null | undefined,
  options?: { useFirstVisible?: boolean },
): FactorySelection {
  if (value === "all") return { kind: "all" };
  const requestedId = typeof value === "string" ? value.toLowerCase() : null;

  const match =
    value == null
      ? (factories.find((factory) => factory.isDefault) ??
        (options?.useFirstVisible ? factories[0] : undefined))
      : factories.find((factory) => factory.id === requestedId);
  return match ? { kind: "factory", factory: match } : { kind: "unavailable" };
}

export function resolveAnalyticsFactory(
  factories: readonly FactorySelectionOption[],
  requested: string | string[] | null | undefined,
): FactorySelectionOption | null {
  const selection = resolveFactorySelection(factories, requested, { useFirstVisible: true });
  return selection.kind === "factory" ? selection.factory : null;
}

export function resolveGovernanceFactorySelection(
  factories: readonly FactorySelectionOption[],
  value: string | string[] | null | undefined,
): Exclude<FactorySelection, { kind: "all" }> {
  const managed = factories.filter(({ canManage }) => canManage);
  const selection = resolveFactorySelection(managed, value, { useFirstVisible: true });
  return selection.kind === "all" ? { kind: "unavailable" } : selection;
}

export const BASE_FACTORY_SWITCH_RESET_PARAMS = [
  "cursor",
  "stage",
  "stageId",
  "sessionId",
  "create",
  "returnTo",
  "after",
] as const;

export function withFactoryQuery(
  href: string,
  value: string | readonly string[] | null | undefined,
) {
  if (value == null) return href;
  const values = typeof value === "string" ? [value] : value;
  if (values.length === 0) return href;
  const url = new URL(href, "http://localhost");
  url.searchParams.delete(FACTORY_QUERY_PARAM);
  for (const entry of values) url.searchParams.append(FACTORY_QUERY_PARAM, entry);
  return url.pathname + url.search + url.hash;
}

export function factorySwitchHref(
  pathname: string,
  search: string,
  value: string,
  resetParams: readonly string[] = [],
) {
  const params = new URLSearchParams(search);
  for (const key of BASE_FACTORY_SWITCH_RESET_PARAMS) params.delete(key);
  for (const key of resetParams) params.delete(key);
  params.set(FACTORY_QUERY_PARAM, value);
  return `${pathname}?${params}`;
}
