import { isDeepStrictEqual } from "node:util";

/**
 * Remove, in place, what ECS adds to a described task definition, so that the
 * rest can be compared with the definition that was registered.
 */
export function removeReadbackDefaults(definition) {
  for (const key of [
    "taskDefinitionArn",
    "revision",
    "status",
    "requiresAttributes",
    "compatibilities",
    "registeredAt",
    "registeredBy",
  ])
    delete definition[key];
  // AWS adds these harmless defaults to otherwise identical definitions.
  for (const key of ["volumes", "placementConstraints"])
    if (isDeepStrictEqual(definition[key], [])) delete definition[key];
  if (isDeepStrictEqual(definition.ephemeralStorage, { sizeInGiB: 20 }))
    delete definition.ephemeralStorage;
  if (definition.enableFaultInjection === false) delete definition.enableFaultInjection;
  for (const container of definition.containerDefinitions ?? []) {
    for (const key of [
      "environment",
      "environmentFiles",
      "secrets",
      "mountPoints",
      "volumesFrom",
      "portMappings",
      "systemControls",
      "resourceRequirements",
      "ulimits",
      "dependsOn",
    ])
      if (isDeepStrictEqual(container[key], [])) delete container[key];
    if (container.cpu === 0) delete container.cpu;
    if (container.privileged === false) delete container.privileged;
    if (container.versionConsistency === "enabled") delete container.versionConsistency;
    if (isDeepStrictEqual(container.logConfiguration?.secretOptions, []))
      delete container.logConfiguration.secretOptions;
    if (isDeepStrictEqual(container.linuxParameters?.capabilities?.add, []))
      delete container.linuxParameters.capabilities.add;
  }
}
