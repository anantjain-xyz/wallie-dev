import { z } from "zod";

export const LINEAR_ROUTE_KEYS = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "rework",
  "merging",
  "done",
  "canceled",
] as const;

export type LinearRouteKey = (typeof LINEAR_ROUTE_KEYS)[number];

export const LINEAR_ROUTE_LABELS: Record<LinearRouteKey, string> = {
  backlog: "Backlog",
  canceled: "Canceled",
  done: "Done",
  in_progress: "In Progress",
  in_review: "In Review",
  merging: "Merging",
  rework: "Rework",
  todo: "Todo",
};

export const DEFAULT_LINEAR_STATUS_MAPPINGS: Record<LinearRouteKey, string[]> = {
  backlog: ["Backlog"],
  canceled: ["Canceled", "Cancelled", "Duplicate"],
  done: ["Done"],
  in_progress: ["In Progress"],
  in_review: ["In Review"],
  merging: ["Merging"],
  rework: ["Rework"],
  todo: ["Todo"],
};

export const DEFAULT_LINEAR_ROUTING_CONFIG = {
  landStageSlug: null,
  reworkStageSlug: "build",
  statusMappings: DEFAULT_LINEAR_STATUS_MAPPINGS,
};

const statusNameSchema = z
  .string()
  .trim()
  .min(1, "Status names cannot be blank.")
  .max(80, "Status names must be 80 characters or fewer.");

const stageSlugSchema = z
  .string()
  .trim()
  .min(1, "Stage slug is required.")
  .max(64, "Stage slug must be 64 characters or fewer.")
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Stage slug must be lowercase kebab-case.");

export const linearStatusMappingsSchema = z.object({
  backlog: z.array(statusNameSchema).min(1),
  canceled: z.array(statusNameSchema).min(1),
  done: z.array(statusNameSchema).min(1),
  in_progress: z.array(statusNameSchema).min(1),
  in_review: z.array(statusNameSchema).min(1),
  merging: z.array(statusNameSchema).min(1),
  rework: z.array(statusNameSchema).min(1),
  todo: z.array(statusNameSchema).min(1),
});

export const linearRoutingUpdateSchema = z.object({
  landStageSlug: stageSlugSchema.nullable(),
  reworkStageSlug: stageSlugSchema,
  statusMappings: linearStatusMappingsSchema,
});

/**
 * Workspace-level save: Linear status names → Wallie actions. Strict, so a payload that also
 * carries stage routing (the retired combined save) is refused rather than half-applied.
 */
export const linearStatusMappingsUpdateSchema = z
  .object({
    statusMappings: linearStatusMappingsSchema,
  })
  .strict();

/** Per-factory save: where Rework goes and which stage lands merged work. */
export const factoryLinearStageRoutingUpdateSchema = z.object({
  expectedFactoryRevisionId: z.string().uuid().nullable().optional(),
  landStageSlug: stageSlugSchema.nullable(),
  reworkStageSlug: stageSlugSchema,
});

export const factoryLinearStageRoutingSchema = z.object({
  landStageId: z.string().uuid().nullable(),
  landStageSlug: z.string().nullable(),
  reworkStageId: z.string().uuid().nullable(),
  reworkStageSlug: z.string(),
});

/** The read model behind the per-factory "Stage routing" controls. */
export const factoryLinearStageRoutingViewSchema = z.object({
  canManage: z.boolean(),
  revisionId: z.string().uuid().nullable(),
  routing: factoryLinearStageRoutingSchema,
  stages: z.array(z.object({ id: z.string(), name: z.string(), slug: z.string() })),
});

export type FactoryLinearStageRouting = z.infer<typeof factoryLinearStageRoutingSchema>;
export type FactoryLinearStageRoutingView = z.infer<typeof factoryLinearStageRoutingViewSchema>;
export type FactoryLinearStageRoutingUpdateInput = z.infer<
  typeof factoryLinearStageRoutingUpdateSchema
>;

/** A factory with no routing row reworks at `build` and merges manually. */
export const DEFAULT_FACTORY_LINEAR_STAGE_ROUTING: FactoryLinearStageRouting = {
  landStageId: null,
  landStageSlug: null,
  reworkStageId: null,
  reworkStageSlug: "build",
};

export type LinearStatusMappings = z.infer<typeof linearStatusMappingsSchema>;

export type LinearRoutingConfig = {
  landStageSlug: string | null;
  reworkStageSlug: string;
  statusMappings: LinearStatusMappings;
};

export type LinearRouteClassification =
  | { action: "ignore"; route: "backlog"; statusName: string }
  | { action: "start_or_continue"; route: "todo" | "in_progress"; statusName: string }
  | { action: "pause"; route: "in_review" | "merging"; statusName: string }
  | { action: "rework"; route: "rework"; stageSlug: string; statusName: string }
  | { action: "land"; route: "merging" | "done"; stageSlug: string; statusName: string }
  | { action: "archive"; route: "canceled" | "done"; statusName: string }
  | { action: "unmapped"; route: null; statusName: string };

export function normalizeLinearStatusName(statusName: string): string {
  return statusName.trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeStatusMappings(
  mappings: LinearStatusMappings,
): Record<LinearRouteKey, string[]> {
  const normalized = {} as Record<LinearRouteKey, string[]>;
  for (const key of LINEAR_ROUTE_KEYS) {
    const seen = new Set<string>();
    normalized[key] = mappings[key]
      .map((name) => name.trim())
      .filter((name) => {
        const normalizedName = normalizeLinearStatusName(name);
        if (!normalizedName || seen.has(normalizedName)) return false;
        seen.add(normalizedName);
        return true;
      });
  }
  return normalized;
}

export function coerceLinearRoutingConfig(value: unknown): LinearRoutingConfig {
  const parsed = linearRoutingUpdateSchema.safeParse(value);
  if (parsed.success) {
    return {
      landStageSlug: parsed.data.landStageSlug,
      reworkStageSlug: parsed.data.reworkStageSlug,
      statusMappings: normalizeStatusMappings(parsed.data.statusMappings) as LinearStatusMappings,
    };
  }
  return DEFAULT_LINEAR_ROUTING_CONFIG;
}

export function classifyLinearStatus(
  statusName: string,
  config: LinearRoutingConfig = DEFAULT_LINEAR_ROUTING_CONFIG,
): LinearRouteClassification {
  const normalizedStatus = normalizeLinearStatusName(statusName);

  for (const route of LINEAR_ROUTE_KEYS) {
    const names = config.statusMappings[route] ?? [];
    if (!names.some((name) => normalizeLinearStatusName(name) === normalizedStatus)) {
      continue;
    }

    switch (route) {
      case "backlog":
        return { action: "ignore", route, statusName };
      case "todo":
      case "in_progress":
        return { action: "start_or_continue", route, statusName };
      case "in_review":
        return { action: "pause", route, statusName };
      case "rework":
        return { action: "rework", route, stageSlug: config.reworkStageSlug, statusName };
      case "merging":
        return config.landStageSlug
          ? { action: "land", route, stageSlug: config.landStageSlug, statusName }
          : { action: "pause", route, statusName };
      case "done":
        return config.landStageSlug
          ? { action: "land", route, stageSlug: config.landStageSlug, statusName }
          : { action: "archive", route, statusName };
      case "canceled":
        return { action: "archive", route, statusName };
    }
  }

  return { action: "unmapped", route: null, statusName };
}

/** A Linear status as last seen, with the name that a status mapping matched last. */
export type ObservedLinearStatus = { mappedNames: string[]; name: string | null };

/**
 * The name to route a Linear status by. Linear keeps a status's ID when someone renames it, so a
 * status whose new name matches nothing follows the name that matched before. A name that matches
 * always wins, and the earlier names must still agree on one action in the current mappings.
 */
export function linearStatusRoutingName(
  statusName: string,
  mappedNames: string[],
  config: LinearRoutingConfig,
): string {
  if (classifyLinearStatus(statusName, config).route) return statusName;
  const [route, ...others] = mappedNames.map((name) => classifyLinearStatus(name, config).route);
  return route && others.every((other) => other === route) ? mappedNames[0]! : statusName;
}
