import { sign } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const app = "6850076960";
const group = "833a5222-71d3-43e7-9847-7799696d7fc0";

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

// Apple processing can outlast a token. Sign each request with a fresh one.
function token() {
  const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8 } = process.env;
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "ES256", kid: ASC_KEY_ID, typ: "JWT" });
  const claims = encode({
    iss: ASC_ISSUER_ID,
    iat: now,
    exp: now + 300,
    aud: "appstoreconnect-v1",
  });
  const message = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(message), {
    key: ASC_KEY_P8,
    dsaEncoding: "ieee-p1363",
  });
  return `${message}.${signature.toString("base64url")}`;
}

async function request(path, body) {
  const response = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new Error(`App Store Connect ${response.status}: ${await response.text()}`);
  }
  if (response.status !== 204) return response.json();
}

export async function distribute(number, api = request, wait = sleep) {
  if (!/^\d+$/.test(number)) throw new Error("Expected a numeric GitHub run number");
  const { data: groups } = await api(`apps/${app}/betaGroups`);
  if (!groups.some((g) => g.id === group && g.attributes.isInternalGroup)) {
    throw new Error("Wallie Internal is missing or is not an internal group");
  }

  const query = new URLSearchParams({
    "filter[app]": app,
    "filter[version]": number,
    "filter[preReleaseVersion.platform]": "IOS",
    include: "betaGroups,buildBetaDetail",
  });
  let assigned = false;
  for (let attempt = 0; attempt < 90; attempt++) {
    if (attempt) await wait(20000);
    const { data, included } = await api(`builds?${query}`);
    if (data.length > 1) throw new Error(`Ambiguous build number ${number}`);
    const [build] = data;
    if (!build) continue;
    const state = build.attributes.processingState;
    const beta = included?.find((item) => item.type === "buildBetaDetails")?.attributes
      .internalBuildState;
    console.log(`Build ${number}: ${state} / ${beta ?? "pending"}`);
    if (state === "PROCESSING") continue;
    if (
      state !== "VALID" ||
      build.attributes.expired ||
      ["MISSING_EXPORT_COMPLIANCE", "PROCESSING_EXCEPTION", "EXPIRED"].includes(beta)
    ) {
      throw new Error(
        `Build ${number} unavailable. Check processing and compliance in App Store Connect.`,
      );
    }
    if (build.relationships.betaGroups.data.some(({ id }) => id === group)) {
      if (beta === "IN_BETA_TESTING") {
        console.log(`Build ${number} is available to Wallie Internal`);
        return;
      }
    } else if (!assigned && (beta === "READY_FOR_BETA_TESTING" || beta === "IN_BETA_TESTING")) {
      await api(`betaGroups/${group}/relationships/builds`, {
        data: [{ type: "builds", id: build.id }],
      });
      assigned = true;
    }
  }
  throw new Error(`Timed out waiting for build ${number}. Check Wallie Internal in TestFlight.`);
}

if (import.meta.main) await distribute(process.env.GITHUB_RUN_NUMBER);
