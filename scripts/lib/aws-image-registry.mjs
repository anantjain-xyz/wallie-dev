import { requireThat } from "./aws-image-command.mjs";

const severityNames = ["INFORMATIONAL", "LOW", "MEDIUM", "HIGH", "CRITICAL", "UNDEFINED"];

/** The repository is ours, immutable and scanned on push by BASIC scanning. */
export async function checkScannedRepository(
  aws,
  { account, repository, repositoryArn, repositoryUrl },
) {
  const repositories = await aws("ecr", "describe-repositories", [
    "--registry-id",
    account,
    "--repository-names",
    repository,
  ]);
  const repo = repositories.repositories?.[0];
  requireThat(
    repositories.repositories?.length === 1 &&
      repo.repositoryArn === repositoryArn &&
      repo.repositoryUri === repositoryUrl &&
      repo.repositoryName === repository &&
      repo.registryId === account &&
      repo.imageTagMutability === "IMMUTABLE" &&
      (repo.imageTagMutabilityExclusionFilters ?? []).length === 0 &&
      repo.encryptionConfiguration?.encryptionType === "AES256" &&
      repo.imageScanningConfiguration?.scanOnPush === true,
    "Repository identity or reviewed settings do not match",
  );
  const tags = await aws("ecr", "list-tags-for-resource", ["--resource-arn", repositoryArn]);
  requireThat(
    tags.tags?.some(
      (item) => item.Key === "WallieStack" && item.Value === "wallie-staging-registry",
    ),
    "Repository ownership marker does not match",
  );
  const scanning = await aws("ecr", "get-registry-scanning-configuration");
  requireThat(
    scanning.registryId === account && scanning.scanningConfiguration?.scanType === "BASIC",
    "BASIC ECR scanning is required in the expected account",
  );
  const effective = await aws("ecr", "batch-get-repository-scanning-configuration", [
    "--repository-names",
    repository,
  ]);
  const coverage = effective.scanningConfigurations?.[0];
  requireThat(
    Array.isArray(effective.failures) &&
      effective.failures.length === 0 &&
      effective.scanningConfigurations?.length === 1 &&
      coverage.repositoryArn === repositoryArn &&
      coverage.repositoryName === repository &&
      coverage.scanOnPush === true &&
      coverage.scanFrequency === "SCAN_ON_PUSH",
    "Effective repository scanning must be BASIC scan-on-push",
  );
}

/** Record a completed scan of one digest; `fresh` means it finished after the upload began. */
export function recordCompletedScan(
  result,
  { account, repository, digest, uploadStartedAt, observedAt },
  receipt,
) {
  requireThat(
    result.registryId === account &&
      result.repositoryName === repository &&
      result.imageId?.imageDigest === digest,
    "Scan response does not identify the expected image digest",
  );
  const status = result.imageScanStatus?.status;
  requireThat(status === "COMPLETE", `ECR scan is not complete (${status ?? "missing status"})`);
  const counts = result.imageScanFindings?.findingSeverityCounts;
  const completedAt = result.imageScanFindings?.imageScanCompletedAt;
  const completedMs =
    typeof completedAt === "number"
      ? completedAt * 1000
      : typeof completedAt === "string" &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(completedAt)
        ? Date.parse(completedAt)
        : NaN;
  requireThat(
    counts &&
      typeof counts === "object" &&
      !Array.isArray(counts) &&
      Object.entries(counts).every(
        ([name, count]) =>
          severityNames.includes(name) && Number.isSafeInteger(count) && count >= 0,
      ) &&
      Number.isFinite(completedMs) &&
      completedMs > 0,
    "ECR scan findings are missing or invalid",
  );
  receipt.scan = {
    status,
    completedAt,
    fresh: completedMs > uploadStartedAt && completedMs <= observedAt,
    counts: Object.fromEntries(severityNames.map((name) => [name, counts[name] ?? 0])),
  };
  requireThat(
    completedMs <= observedAt,
    "ECR scan timestamp is in the future; check the host clock",
  );
}
