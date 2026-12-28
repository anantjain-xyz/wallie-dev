export const account = "123456789012";
export const region = "us-west-2";
export const arn = (component: string) =>
  `arn:aws:secretsmanager:${region}:${account}:secret:/wallie/staging/${component}/runtime-AbC123`;
export const versionIds = { web: "a".repeat(32), worker: "b".repeat(32) };

/** The manifest of a self-hosted staging deployment with a web and a worker task. */
export function appTaskManifest() {
  return {
    schemaVersion: 1,
    account,
    region,
    existingWallieSupabaseUrl: "https://production.supabase.co",
    publicConfig: {
      NEXT_PUBLIC_APP_URL: "https://staging.wallie.dev",
      NEXT_PUBLIC_SUPABASE_URL: "https://supabase.staging.wallie.dev",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_staging_public",
    },
    images: { web: `sha256:${"a".repeat(64)}`, worker: `sha256:${"b".repeat(64)}` },
    runtimeSecrets: {
      web: { arn: arn("web"), versionId: versionIds.web },
      worker: { arn: arn("worker"), versionId: versionIds.worker },
    },
  };
}

/** The manifest of the web-only deployment on the hosted Supabase project. */
export function hostedAppTaskManifest() {
  const input = appTaskManifest();
  return {
    schemaVersion: 2,
    mode: "hosted-web-existing",
    account,
    region,
    existingWallieSupabaseUrl: input.existingWallieSupabaseUrl,
    hostedSupabaseUrl: input.existingWallieSupabaseUrl,
    publicConfig: {
      ...input.publicConfig,
      NEXT_PUBLIC_APP_URL: "https://aws-staging.wallie.dev",
      NEXT_PUBLIC_SUPABASE_URL: input.existingWallieSupabaseUrl,
    },
    images: { web: input.images.web },
    runtimeSecrets: { web: input.runtimeSecrets.web },
  };
}
