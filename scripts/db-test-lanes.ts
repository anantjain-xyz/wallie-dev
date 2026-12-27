// Isolated copies of the migrated local database behind `pnpm check:db-tests --lanes <n>`.
//
// Starting Supabase takes longer than a shard's tests, and one pgTAP run keeps
// one CPU busy. A lane is a second Postgres container on a copy of the data
// volume, so one started stack can serve several pgTAP runs at the same time.
// Lanes share no cluster: roles, locks and pg_stat_activity, which the
// concurrency tests poll, stay separate.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const DOCKER_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 60_000;

/** Tests open their second connections to this host, so each lane answers to it. */
const DATABASE_HOST = "supabase_db_wallie-dev";
const LANE_IMAGE = "wallie-db-test-lane";
const laneName = (index: number) => `${LANE_IMAGE}-${index + 1}`;

async function docker(...args: string[]): Promise<string> {
  const { stdout } = await exec("docker", args, { timeout: DOCKER_TIMEOUT_MS });
  return stdout.trim();
}

/** The container that publishes the local stack's database port. */
async function databaseContainer(port: string): Promise<string> {
  const names = (await docker("ps", "--filter", `publish=${port}`, "--format", "{{.Names}}"))
    .split("\n")
    .filter(Boolean);
  if (names.length !== 1) throw new Error("The local database container was not found.");
  return names[0]!;
}

async function removeLane(name: string) {
  // Each may be missing: a run can stop between creating them.
  await docker("rm", "--force", name).catch(() => {});
  await docker("volume", "rm", "--force", name).catch(() => {});
  await docker("network", "rm", name).catch(() => {});
}

async function waitUntilReady(name: string) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    try {
      await docker("exec", name, "pg_isready", "-U", "postgres", "-h", "127.0.0.1");
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

async function startLane(name: string): Promise<string> {
  // A network per lane lets every lane use the same host name. Loopback would
  // not do: Postgres trusts it, and dblink refuses a connection without a password.
  await docker("network", "create", name);
  await docker(
    ...["run", "--detach", "--name", name],
    ...["--network", name, "--network-alias", DATABASE_HOST],
    ...["--publish", "127.0.0.1::5432", "--volume", `${name}:/var/lib/postgresql/data`],
    LANE_IMAGE,
  );
  await waitUntilReady(name);
  const address = (await docker("port", name, "5432/tcp")).split("\n")[0]!;
  return `postgresql://postgres:postgres@${address}/postgres?sslmode=disable`;
}

/** Removes the lanes, their volumes, networks and shared image. */
export async function removeDatabaseLanes(count: number) {
  await Promise.all(Array.from({ length: count }, (_, index) => removeLane(laneName(index))));
  await docker("image", "rm", "--force", LANE_IMAGE).catch(() => {});
}

/**
 * Copies the local database into `count` lanes and returns their URLs. The
 * original stays untouched apart from a pause of about a second.
 */
export async function createDatabaseLanes(databaseUrl: URL, count: number): Promise<string[]> {
  await removeDatabaseLanes(count);
  const source = await databaseContainer(databaseUrl.port);
  const image = await docker("inspect", source, "--format", "{{.Config.Image}}");
  // The image keeps the configuration that `supabase start` wrote in the container.
  await docker("commit", source, LANE_IMAGE);
  const names = Array.from({ length: count }, (_, index) => laneName(index));
  await Promise.all(names.map((name) => docker("volume", "create", name)));
  // A paused server writes nothing, so every copy is one point in time and
  // Postgres recovers it like after a power cut.
  await docker("pause", source);
  try {
    await Promise.all(
      names.map((name) =>
        docker(
          ...["run", "--rm", "--entrypoint", "cp", "--volumes-from", `${source}:ro`],
          ...["--volume", `${name}:/lane`, image],
          ...["-a", "/var/lib/postgresql/data/.", "/lane/"],
        ),
      ),
    );
  } finally {
    await docker("unpause", source);
  }
  return Promise.all(names.map(startLane));
}
