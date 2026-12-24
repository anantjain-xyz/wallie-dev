import { sign } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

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

async function request(path, body, deadline) {
  const response = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([deadline, AbortSignal.timeout(30000)]),
  });
  if (!response.ok) {
    const error = new Error(`App Store Connect ${response.status}: ${await response.text()}`);
    error.status = response.status;
    throw error;
  }
  if (response.status !== 204) return response.json();
}

function transient(error) {
  return (
    error.status === 429 ||
    error.status >= 500 ||
    error.name === "TimeoutError" ||
    (error instanceof TypeError && error.cause?.code != null)
  );
}

export async function distribute(
  number,
  api = request,
  wait = sleep,
  deadline = AbortSignal.timeout(30 * 60_000),
) {
  if (!/^\d+$/.test(number)) throw new Error("Expected a numeric GitHub run number");
  try {
    await poll(number, api, wait, deadline);
  } catch (error) {
    if (!deadline.aborted) throw error;
    throw new Error(`Timed out waiting for build ${number}. Check Wallie Internal in TestFlight.`, {
      cause: error,
    });
  }
}

async function poll(number, api, wait, deadline) {
  const query = new URLSearchParams({
    "filter[app]": app,
    "filter[version]": number,
    "filter[preReleaseVersion.platform]": "IOS",
    include: "betaGroups,buildBetaDetail",
  });
  let checkedGroup = false;
  let assigned = false;
  for (;;) {
    deadline.throwIfAborted();
    try {
      if (!checkedGroup) {
        const { data: groups } = await api(`apps/${app}/betaGroups`, undefined, deadline);
        if (!groups.some((g) => g.id === group && g.attributes.isInternalGroup)) {
          throw new Error("Wallie Internal is missing or is not an internal group");
        }
        checkedGroup = true;
      }
      const { data, included } = await api(`builds?${query}`, undefined, deadline);
      const action = nextAction(number, data, included);
      if (action === "done") {
        console.log(`Build ${number} is available to Wallie Internal`);
        return;
      }
      if (!assigned && action === "assign") {
        await api(
          `betaGroups/${group}/relationships/builds`,
          { data: [{ type: "builds", id: data[0].id }] },
          deadline,
        );
        assigned = true;
      }
    } catch (error) {
      if (!transient(error)) throw error;
      // Recheck membership before retrying an assignment whose response was lost.
      console.warn(`Temporary App Store Connect error (${error.status ?? error.name}). Retrying.`);
    }
    await wait(20_000, undefined, { signal: deadline });
  }
}

function nextAction(number, data, included) {
  if (data.length > 1) throw new Error(`Ambiguous build number ${number}`);
  const [build] = data;
  if (!build) return "wait";
  const state = build.attributes.processingState;
  const beta = included?.find((item) => item.type === "buildBetaDetails")?.attributes
    .internalBuildState;
  console.log(`Build ${number}: ${state} / ${beta ?? "pending"}`);
  if (state === "PROCESSING") return "wait";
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
    return beta === "IN_BETA_TESTING" ? "done" : "wait";
  }
  return beta === "READY_FOR_BETA_TESTING" || beta === "IN_BETA_TESTING" ? "assign" : "wait";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await distribute(process.env.GITHUB_RUN_NUMBER);
}
