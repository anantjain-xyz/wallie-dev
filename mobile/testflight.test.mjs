import assert from "node:assert/strict";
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

test("times out when the upload never appears", async () => {
  await assert.rejects(
    distribute("42", async (path) => (path.startsWith("apps/") ? groups : { data: [] }), noWait),
    /Timed out/,
  );
});
