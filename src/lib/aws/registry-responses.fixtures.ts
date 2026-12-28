/** AWS's answers for the staging account and one of its immutable, scanned repositories. */
export function registryResponses(repositoryName: string) {
  const account = "123456789012";
  const repositoryArn = `arn:aws:ecr:us-west-2:${account}:repository/${repositoryName}`;
  return {
    identity: {
      Account: account,
      Arn: `arn:aws:iam::${account}:user/wallie-local`,
      UserId: "AIDAABCDEFGHIJKLMNOPQ",
    },
    repo: {
      repositoryName,
      repositoryUri: `${account}.dkr.ecr.us-west-2.amazonaws.com/${repositoryName}`,
      repositoryArn,
      registryId: account,
      imageTagMutability: "IMMUTABLE",
      imageScanningConfiguration: { scanOnPush: true },
      encryptionConfiguration: { encryptionType: "AES256" },
    },
    tags: [{ Key: "WallieStack", Value: "wallie-staging-registry" }],
    registryScan: { registryId: account, scanningConfiguration: { scanType: "BASIC" } },
    effective: {
      failures: [],
      scanningConfigurations: [
        { repositoryName, repositoryArn, scanOnPush: true, scanFrequency: "SCAN_ON_PUSH" },
      ],
    },
  };
}
