import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { distribute } from "./testflight.mjs";

const group = "833a5222-71d3-43e7-9847-7799696d7fc0";
const groups = { data: [{ id: group, attributes: { isInternalGroup: true } }] };
const noWait = async () => {};

function build(processingState, internalBuildState, member = false) {
  return {
    data: [
      {
        id: "uploaded",
        attributes: { processingState },
        relationships: { betaGroups: { data: member ? [{ id: group }] : [] } },
      },
    ],
    included: [{ type: "buildBetaDetails", attributes: { internalBuildState } }],
  };
}

test("waits for the exact iOS build, adds it once and verifies availability", async () => {
  const ready = build("VALID", "READY_FOR_BETA_TESTING");
  const responses = [
    { data: [] },
    build("PROCESSING"),
    ready,
    ready,
    build("VALID", "IN_BETA_TESTING", true),
  ];
  const writes = [];
  await distribute(
    "42",
    async (path, body) => {
      if (path === "apps/6850076960/betaGroups") return groups;
      if (body) {
        writes.push({ path, body });
        return;
      }
      const url = new URL(path, "https://api.appstoreconnect.apple.com/v1/");
      assert.equal(url.pathname, "/v1/builds");
      assert.equal(url.searchParams.get("filter[app]"), "6850076960");
      assert.equal(url.searchParams.get("filter[version]"), "42");
      assert.equal(url.searchParams.get("filter[preReleaseVersion.platform]"), "IOS");
      return responses.shift();
    },
    noWait,
  );
  assert.deepEqual(writes, [
    {
      path: `betaGroups/${group}/relationships/builds`,
      body: { data: [{ type: "builds", id: "uploaded" }] },
    },
  ]);
  assert.equal(responses.length, 0);
});

test("never assigns a build to an external group", async () => {
  await assert.rejects(
    distribute(
      "42",
      async () => ({ data: [{ id: group, attributes: { isInternalGroup: false } }] }),
      noWait,
    ),
    /internal group/,
  );
});

test("fails on rejected builds and missing export compliance", async () => {
  for (const result of [build("INVALID"), build("VALID", "MISSING_EXPORT_COMPLIANCE")]) {
    await assert.rejects(
      distribute("42", async (path) => (path.startsWith("apps/") ? groups : result), noWait),
      /unavailable/,
    );
  }
});

test("the CLI starts distribution even without import.meta.main", () => {
  const result = spawnSync(process.execPath, ["testflight.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { GITHUB_RUN_NUMBER: "invalid" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Expected a numeric GitHub run number/);
});

test("recovers from a 503 and checks membership after a lost write response", async () => {
  let reads = 0;
  let writes = 0;
  await distribute(
    "42",
    async (path, body) => {
      if (path.startsWith("apps/")) return groups;
      if (body) {
        writes++;
        throw new DOMException("Request timed out", "TimeoutError");
      }
      reads++;
      if (reads === 1) throw Object.assign(new Error("Unavailable"), { status: 503 });
      if (reads === 2) return build("VALID", "READY_FOR_BETA_TESTING");
      return build("VALID", "IN_BETA_TESTING", true);
    },
    noWait,
  );
  assert.equal(writes, 1);
  assert.equal(reads, 3);
});

test("fails immediately on a permission error", async () => {
  const denied = Object.assign(new Error("Forbidden"), { status: 403 });
  await assert.rejects(
    distribute(
      "42",
      async () => {
        throw denied;
      },
      assert.fail,
    ),
    denied,
  );
});

test("the deadline includes Apple request time and stops further polls", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    distribute(
      "42",
      async (path, body, signal) => {
        assert.equal(signal, controller.signal);
        calls++;
        if (path.startsWith("apps/")) return groups;
        controller.abort();
        signal.throwIfAborted();
      },
      assert.fail,
      controller.signal,
    ),
    /Timed out waiting for build 42/,
  );
  assert.equal(calls, 2);
});

test("the deadline interrupts the delay between polls", async () => {
  const controller = new AbortController();
  await assert.rejects(
    distribute(
      "42",
      async (path) => (path.startsWith("apps/") ? groups : { data: [] }),
      async (ms, value, { signal }) => {
        assert.equal(ms, 20000);
        assert.equal(signal, controller.signal);
        controller.abort();
        signal.throwIfAborted();
      },
      controller.signal,
    ),
    /Timed out waiting for build 42/,
  );
});
