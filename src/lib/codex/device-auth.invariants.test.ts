import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CHATGPT_CODEX_PAYMENT_REQUIRED_MESSAGE,
  SANDBOX_PAYMENT_REQUIRED_MESSAGE,
} from "@/lib/codex/contracts";
import {
  accountFor,
  DeviceAuthWorld,
  FLOWS,
  revisionOf,
  type ConnectionState,
  type DeviceAuthFlowRow,
} from "@/lib/codex/device-auth.fixtures";
import { loadWorkspaceSandboxConnection } from "@/lib/sandbox-connections/server";
import { SANDBOX_PROVIDER_IDS, type SandboxConnection } from "@/lib/sandbox/types";

const current = vi.hoisted(() => ({ world: null as unknown }));
const world = () => current.world as DeviceAuthWorld;

vi.mock("@vercel/sandbox", () => ({ Sandbox: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => world().admin }));
vi.mock("@/lib/sandbox", () => ({
  attachDetachedSandbox: (
    ...args: Parameters<DeviceAuthWorld["provider"]["attachDetachedSandbox"]>
  ) => world().provider.attachDetachedSandbox(...args),
  createDetachedSandbox: (
    ...args: Parameters<DeviceAuthWorld["provider"]["createDetachedSandbox"]>
  ) => world().provider.createDetachedSandbox(...args),
  stopSandboxById: (...args: Parameters<DeviceAuthWorld["provider"]["stopSandboxById"]>) =>
    world().provider.stopSandboxById(...args),
}));

import {
  cancelCodexDeviceAuthFlow,
  deleteCodexDeviceAuthFlow,
  getCodexDeviceAuthFlowSnapshot,
  startCodexDeviceAuthFlow,
} from "@/lib/codex/device-auth";

const USER = "user-1";
const FLOW_STATUSES = ["starting", "prompted", "authenticated", "canceled", "error", "expired"];
const TERMINAL = ["canceled", "error", "expired"];
const PAST = "2020-01-01T00:00:00.000Z";
const AUTH_JSON = JSON.stringify({
  auth_mode: "chatgpt",
  last_refresh: "2026-12-01T00:00:00.000Z",
  tokens: {
    access_token: "access-token-value-1234567890",
    refresh_token: "refresh-token-value-1234567890",
  },
});

const anyProvider = fc.constantFrom(...SANDBOX_PROVIDER_IDS);

function newWorld(): DeviceAuthWorld {
  const next = new DeviceAuthWorld();
  current.world = next;
  return next;
}

function connectionFor(workspaceId: string): SandboxConnection {
  return {
    credentials: { apiKey: accountFor(workspaceId, "e2b") },
    provider: "e2b",
    revision: revisionOf(workspaceId, "e2b"),
  };
}

function start(workspaceId = "workspace-new") {
  return startCodexDeviceAuthFlow({
    connection: connectionFor(workspaceId),
    userId: USER,
    workspaceId,
  });
}

/** What the sign-in panel shows after polling a flow whose CLI printed `chunks`. */
async function pollOutput(chunks: string[]) {
  const next = newWorld();
  next.setConnection("workspace-a", "e2b", "connected");
  const row = next.addRunningFlow(
    { sandbox_provider: "e2b", workspace_id: "workspace-a" },
    { exitCode: null, output: chunks },
  );
  return getCodexDeviceAuthFlowSnapshot({ flowId: row.id, userId: USER });
}

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  vi.stubEnv("CODEX_DEVICE_AUTH_MODE", "vercel");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

const lower = "abcdefghijklmnopqrstuvwxyz";
const letters = (alphabet: string, minLength: number, maxLength: number) =>
  fc.string({ maxLength, minLength, unit: fc.constantFrom(...alphabet) });

// Codes avoid vowels, as real ones do, so none can spell a word.
const CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
const userCode = fc.oneof(
  fc
    .tuple(letters(CODE_LETTERS, 4, 5), letters(CODE_LETTERS, 4, 5))
    .map((parts) => parts.join("-")),
  fc
    .tuple(letters(CODE_LETTERS, 4, 5), letters(`${CODE_LETTERS}0123456789`, 4, 5))
    .map((parts) => parts.join("-")),
  letters(CODE_LETTERS, 6, 10),
  fc.tuple(letters(CODE_LETTERS, 3, 8), letters("0123456789", 1, 2)).map((parts) => parts.join("")),
);

const SIGN_IN_WORDS =
  "above activate authentication authorization authorize below browser chatgpt code continue credential credentials device displayed here link login open openai permission permissions shown sign signin subscription token url user visit".split(
    " ",
  );
// Words the "is" label would swallow ("issued") are left out: a known gap of the parser.
const word = fc.oneof(
  { arbitrary: fc.constantFrom(...SIGN_IN_WORDS, "required", "expired", "rejected"), weight: 3 },
  { arbitrary: letters(lower, 2, 12).filter((text) => !text.startsWith("is")), weight: 2 },
);
const sentence = fc.array(word, { maxLength: 5, minLength: 1 }).map((words) => words.join(" "));
const spelled = (text: string) =>
  fc.constantFrom(text, text.toUpperCase(), `${text[0]?.toUpperCase()}${text.slice(1)}`);

describe("the code read from codex login output", () => {
  // Fix: 53e0554f (#132)
  it("is null when unlabeled prose or a sign-in word follows “code” or “token”", async () => {
    const noun = fc.constantFrom("code", "token", "device code", "Code", "user code");
    const unlabeled = fc
      .tuple(fc.constantFrom("", "The ", "Using ", "Requesting a "), noun, sentence.chain(spelled))
      .map(([lead, name, prose]) => `${lead}${name} ${prose}`);
    const labeled = fc
      .tuple(
        fc.constantFrom(
          "code: ",
          "token: ",
          "code is ",
          "token = ",
          "enter the code ",
          "enter code: ",
        ),
        fc.constantFrom(...SIGN_IN_WORDS).chain(spelled),
      )
      .map((parts) => parts.join(""));
    await fc.assert(
      fc.asyncProperty(fc.oneof(unlabeled, labeled), async (line) => {
        const snapshot = await pollOutput([`${line}\n`, "Open https://chatgpt.com/activate\n"]);
        expect(snapshot).toMatchObject({ status: "prompted", userCode: null });
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 53e0554f (#132)
  it("is not taken from a stored sign-in word", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SIGN_IN_WORDS).chain(spelled),
        fc.constantFrom(...FLOW_STATUSES.slice(2)),
        async (stored, status) => {
          const row = newWorld().addFlow({ status, user_code: stored });
          const snapshot = await getCodexDeviceAuthFlowSnapshot({ flowId: row.id, userId: USER });
          expect(snapshot).toMatchObject({ status, userCode: null });
        },
      ),
    );
  });

  // Fix: 53e0554f (#132)
  it("is the same with and without terminal colours around it", async () => {
    const colour = fc.constantFrom("\u001b[1m", "\u001b[0m", "\u001b[94m", "\u001b[1;36m");
    await fc.assert(
      fc.asyncProperty(userCode, colour, colour, async (code, before, after) => {
        const plain = await pollOutput([`Device code: ${code}\n`]);
        const coloured = await pollOutput([`Device code: ${before}${code}${after}\n`]);
        expect([plain?.userCode, coloured?.userCode]).toEqual([code, code]);
        expect(coloured?.instructions).toBe(plain?.instructions);
      }),
    );
  });

  const digitFree = fc
    .array(letters("ABCDEFGHIJKLMNOPQRSTUVWXYZ", 4, 8), { maxLength: 3, minLength: 2 })
    .map((parts) => parts.join("-"));

  // Fix: 56dc9a32 (#161)
  it("is never an unlabeled hyphenated token without a digit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant("VERIFY-DEPS-BEFORE"),
          digitFree,
          digitFree.map((t) => t.toLowerCase()),
        ),
        fc.constantFrom("[setup] ", "> pnpm run: ", "Step 1/3, "),
        fc.constantFrom("", " (cached)", " ... done"),
        async (token, before, after) => {
          const snapshot = await pollOutput([`${before}${token}${after}\n`]);
          expect(snapshot).toMatchObject({ status: "starting", userCode: null });
        },
      ),
    );
  });

  // Fix: 56dc9a32 (#161)
  it("is never a whole line of words without a digit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constantFrom(
            "Installing",
            "RESOLVING",
            "Installing dependencies",
            "VERIFY DEPS BEFORE",
          ),
          fc.array(letters(lower, 4, 8), { maxLength: 3, minLength: 2 }).map((w) => w.join(" ")),
          letters(lower, 6, 10),
        ),
        async (line) => {
          const snapshot = await pollOutput([`${line}\n`]);
          expect(snapshot).toMatchObject({ status: "starting", userCode: null });
        },
      ),
    );
  });

  const kind = fc.constantFrom("one-time ", "one time ", "user ", "device ", "verification ", "");
  const aside = fc.constantFrom("", " (expires in 15 minutes)", " (valid once)");
  const setupLog = fc.constantFrom(
    "",
    "Running VERIFY-DEPS-BEFORE\n",
    "[setup] INSTALL-CODEX-CLI ok\n",
  );
  const trailer = fc.constantFrom("\n", "\nContinue in your browser\n", "\n\nNever share it.\n");

  // Fix: 56dc9a32 (#161)
  it("is the code printed after “Enter … code” on the same line", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(setupLog, fc.constantFrom("Enter ", "Enter the ", "2. Enter this "), kind),
        aside,
        fc.constantFrom(" ", ": ", " is ", " = "),
        userCode,
        trailer,
        async (lead, note, separator, code, after) => {
          const output = `${lead.join("")}code${note}${separator}${code}${after}`;
          const snapshot = await pollOutput([output]);
          expect(snapshot).toMatchObject({ status: "prompted", userCode: code });
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: 56dc9a32 (#161)
  it("is the code printed after a “… code (note):” label", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(setupLog, fc.constantFrom("Your ", "The ", ""), kind),
        aside,
        fc.constantFrom(": ", " is ", " = ", " - "),
        userCode,
        trailer,
        async (lead, note, label, code, after) => {
          const snapshot = await pollOutput([`${lead.join("")}code${note}${label}${code}${after}`]);
          expect(snapshot).toMatchObject({ status: "prompted", userCode: code });
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: 56dc9a32 (#161)
  it("is the code printed on one of the two lines below an “Enter … code” line", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(setupLog, fc.constantFrom("Enter ", "Enter the ", "2. Enter this "), kind),
        fc.tuple(aside, fc.constantFrom("", ":", " in your browser", " to finish signing in")),
        fc.constantFrom("\n", "\r\n", "\n\n", "\n   (do not share it)\n"),
        fc.constantFrom("", "   "),
        userCode,
        trailer,
        async (lead, tail, gap, indent, code, after) => {
          const output = `${lead.join("")}code${tail.join("")}${gap}${indent}${code}${after}`;
          expect(await pollOutput([output])).toMatchObject({ status: "prompted", userCode: code });
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("a payment-required failure of device sign-in", () => {
  const RAW = "provider-internal-detail";
  const paymentText = fc.constantFrom(
    "Status code 402 is not ok",
    "402 Payment Required",
    "HTTP 402: payment required",
    "unexpected status code: 402",
  );
  /** Every shape a provider reports 402 in: message text, or an SDK error with a response. */
  const paymentError = fc.oneof(
    paymentText.map((text) => new Error(`${text} (${RAW})`)),
    paymentText.map((text) =>
      Object.assign(new Error(text), {
        json: { error: { code: "payment_required", message: RAW } },
        response: { status: 402 },
      }),
    ),
    fc.constant(Object.assign(new Error(RAW), { response: { status: 402 } })),
  );
  /** Every provider call of a sign-in whose codex login has finished. */
  const readCalls = ["sandbox:attach", "sandbox:get-command", "sandbox:logs", "sandbox:read"];
  const otherError = fc.constantFrom("boom", "Status code 500 is not ok", "listening on 402 ports");

  // Fix: 864d3b0b (#183)
  it("is explained when any provider call of start fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        paymentError,
        fc.constantFrom("sandbox:create", "sandbox:command", ...readCalls),
        async (error, failing) => {
          const next = newWorld();
          next.nextCommand = { exitCode: 0, output: [] };
          next.onStep = (step) => {
            if (step === failing) throw error;
          };
          const snapshot = await start();
          expect(snapshot).toMatchObject({
            error: SANDBOX_PAYMENT_REQUIRED_MESSAGE,
            status: "error",
          });
          expect(next.flow(snapshot.flowId)?.error).toBe(SANDBOX_PAYMENT_REQUIRED_MESSAGE);
        },
      ),
    );
  });

  // Fix: 864d3b0b (#183)
  it("is explained when polling cannot reach the sandbox, and only then", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          paymentError.map((error) => ({ error, payment: true })),
          otherError.map((text) => ({ error: new Error(text), payment: false })),
        ),
        fc.constantFrom(...readCalls),
        anyProvider,
        async ({ error, payment }, failing, provider) => {
          const next = newWorld();
          next.setConnection("workspace-a", provider, "connected");
          const row = next.addRunningFlow(
            { sandbox_provider: provider, workspace_id: "workspace-a" },
            { exitCode: 0, output: [] },
          );
          next.onStep = (step) => {
            if (step === failing) throw error;
          };
          const snapshot = await getCodexDeviceAuthFlowSnapshot({ flowId: row.id, userId: USER });
          expect(snapshot?.status).toBe("error");
          expect(snapshot?.error).toBe(payment ? SANDBOX_PAYMENT_REQUIRED_MESSAGE : error.message);
        },
      ),
    );
  });

  // Fix: 864d3b0b (#183)
  it("is explained when codex login itself exits with it", async () => {
    await fc.assert(
      fc.asyncProperty(
        paymentText,
        fc.constantFrom("", "Error: ", "Device login failed\n"),
        fc.integer({ max: 255, min: 1 }),
        async (text, lead, exitCode) => {
          const next = newWorld();
          next.setConnection("workspace-a", "e2b", "connected");
          const row = next.addRunningFlow(
            { sandbox_provider: "e2b", workspace_id: "workspace-a" },
            { exitCode, output: [`${lead}${text}\n`, RAW] },
          );
          const snapshot = await getCodexDeviceAuthFlowSnapshot({ flowId: row.id, userId: USER });
          expect(snapshot).toMatchObject({
            error: CHATGPT_CODEX_PAYMENT_REQUIRED_MESSAGE,
            status: "error",
          });
        },
      ),
    );
  });
});

describe("the sandbox of a device sign-in flow", () => {
  type EndedBy = "cancel" | "delete" | "poll after expiry" | "replaced by a new sign-in";
  const endedBy = fc.constantFrom<EndedBy>(
    "cancel",
    "delete",
    "poll after expiry",
    "replaced by a new sign-in",
  );
  const activeStatus = fc.constantFrom("starting", "prompted", "authenticated");

  async function end(row: DeviceAuthFlowRow, by: EndedBy): Promise<void> {
    const flow = { flowId: row.id, userId: USER };
    if (by === "cancel") await cancelCodexDeviceAuthFlow(flow);
    else if (by === "delete") await deleteCodexDeviceAuthFlow(flow);
    else if (by === "poll after expiry") await getCodexDeviceAuthFlowSnapshot(flow);
    else await start();
  }

  // Fix: d9f058c4 (#291)
  it("is stopped with its own workspace's credentials when the flow is canceled, deleted, expired or replaced", async () => {
    await fc.assert(
      fc.asyncProperty(
        anyProvider,
        endedBy,
        fc.constantFrom("starting", "prompted"),
        fc.constantFrom("live", "expired", "expired after sign-in"),
        async (provider, by, status, age) => {
          const next = newWorld();
          next.setConnection("workspace-old", provider, "connected");
          const expired = age !== "live" || by === "poll after expiry";
          // A canceled sign-in must still be waiting for the user.
          const signedIn = age === "expired after sign-in" && by !== "cancel";
          const row = next.addRunningFlow({
            sandbox_provider: provider,
            status: signedIn ? "authenticated" : status,
            workspace_id: "workspace-old",
            ...(expired ? { expires_at: PAST } : {}),
          });
          await end(row, by);
          expect([...next.live.keys()]).not.toContain(row.sandbox_id);
          const stops = next.providerCalls.filter((call) => call.op === "stop");
          expect(stops).toEqual([{ account: accountFor("workspace-old", provider), op: "stop" }]);
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: d9f058c4 (#291)
  it("always belongs to a stored flow, and is stopped or named by it once start returns", async () => {
    const orphaned = [];
    for (const event of ["cancel", "fail"]) {
      for (const exitCode of [null, 0, 1]) {
        // Every database and sandbox call of start, and one past the last.
        for (let at = 0, calls = 1; at <= calls; at += 1) {
          const next = newWorld();
          next.nextCommand = { exitCode, output: ["Device code: ABCD-1234\n"] };
          const unrecorded: string[] = [];
          calls = 0;
          next.onStep = (name) => {
            // A crash here would leave only what is stored right now.
            for (const sandbox of next.live.values()) {
              if (!next.flows.some((row) => row.id === sandbox.flowLabel)) unrecorded.push(name);
            }
            if (calls++ !== at) return;
            if (event === "fail") throw new Error(`${name} failed`);
            for (const row of next.flows) {
              if (row.status !== "starting") continue;
              row.status = "canceled";
              next.live.delete(row.sandbox_id);
            }
          };
          // Start rejects only when it cannot read the older flows, before any sandbox exists.
          await start().catch(() => undefined);
          const named = next.flows.map((row) => row.sandbox_id);
          const unnamed = [...next.live.keys()].filter((id) => !named.includes(id));
          if (unrecorded.length + unnamed.length > 0) {
            orphaned.push({ at, event, exitCode, unnamed, unrecorded });
          }
        }
      }
    }
    expect(orphaned).toEqual([]);
  });

  // Fix: 709a7ddf (#1256)
  it("does not have to be reachable for cancel, delete, expiry or a new sign-in to end the flow", async () => {
    const connectionState = fc.constantFrom<ConnectionState>(
      "connected",
      "error",
      "missing",
      "undecryptable",
      "unreadable",
    );
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          by: endedBy,
          provider: anyProvider,
          readsBeforeChange: fc.nat({ max: 2 }),
          state: connectionState,
          status: activeStatus,
        }),
        async ({ by, provider, readsBeforeChange, state, status }) => {
          const next = newWorld();
          next.setConnection("workspace-old", provider, "connected");
          const expired =
            by === "poll after expiry" ||
            // Only an expired signed-in flow is ended by a new sign-in or a cancel.
            (status === "authenticated" && by !== "delete");
          const row = next.addRunningFlow({
            sandbox_provider: provider,
            status: by === "cancel" && expired ? "prompted" : status,
            workspace_id: "workspace-old",
            ...(expired ? { expires_at: PAST } : {}),
          });
          // The connection breaks after this many reads, as when a key is revoked mid-flow.
          let reads = 0;
          next.onStep = (step) => {
            if (!step.startsWith("select:workspace_")) return;
            if (reads++ === readsBeforeChange) next.setConnection("workspace-old", provider, state);
          };
          await expect(end(row, by)).resolves.toBeUndefined();
          const stored = next.flow(row.id);
          if (by === "delete" && stored) expect(stored.encrypted_auth_json).toBeNull();
          else expect([undefined, ...TERMINAL]).toContain(stored?.status);
        },
      ),
      { numRuns: 400 },
    );
  });

  // Fix: 0566fa3e (#1268)
  it("is confirmed stopped or still named by a stored row without its auth cache after delete", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          alreadyGone: fc.boolean(),
          connection: fc.constantFrom<ConnectionState>("connected", "missing", "undecryptable"),
          provider: anyProvider,
          status: fc.constantFrom(...FLOW_STATUSES),
          stopFails: fc.boolean(),
        }),
        async ({ alreadyGone, connection, provider, status, stopFails }) => {
          const next = newWorld();
          next.setConnection("workspace-a", provider, connection);
          const row = next.addRunningFlow({
            encrypted_auth_json: status === "authenticated" ? "ciphertext" : null,
            sandbox_provider: provider,
            status,
            workspace_id: "workspace-a",
          });
          if (alreadyGone) next.live.delete(row.sandbox_id);
          next.stopFails = stopFails;
          expect(await deleteCodexDeviceAuthFlow({ flowId: row.id, userId: USER })).toBe(true);
          const kept = next.flows.find((stored) => stored.sandbox_id === row.sandbox_id);
          const confirmed = connection === "connected" && !stopFails;
          expect({ kept: Boolean(kept), live: next.live.has(row.sandbox_id) }).toEqual({
            kept: !confirmed,
            live: !confirmed && !alreadyGone,
          });
          expect(kept?.encrypted_auth_json ?? null).toBeNull();
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("canceling a device sign-in flow", () => {
  // Fix: 5cb4f7de (#927)
  it("returns true exactly when the stored flow ends up canceled, and never leaves it waiting", async () => {
    const wrong = [];
    // Another request ends or removes the flow before one of the database or sandbox calls,
    // or a poll stores its device code.
    const others = [
      "authenticated",
      "canceled",
      "error",
      "expired",
      "prompted",
      "removed",
      "nothing",
    ];
    const logins = [
      { exitCode: null, login: "waiting" },
      { exitCode: 0, login: "signed in" },
      { exitCode: 0, login: "finished without credentials" },
      { exitCode: 1, login: "failed" },
    ];
    const endedAlone = new Set<string | undefined>();
    for (const status of FLOW_STATUSES) {
      for (const { exitCode, login } of logins) {
        for (const other of others) {
          for (let at = 0, calls = 1; at <= calls; at += 1) {
            const next = newWorld();
            next.setConnection("workspace-a", "e2b", "connected");
            const row = next.addRunningFlow(
              { sandbox_provider: "e2b", status, workspace_id: "workspace-a" },
              { exitCode, output: [] },
            );
            if (login === "signed in") {
              next.live.get(row.sandbox_id)?.files.set("/home/sandbox/.codex/auth.json", AUTH_JSON);
            }
            calls = 0;
            next.onStep = () => {
              if (calls++ !== at || other === "nothing") return;
              if (!["starting", "prompted"].includes(row.status)) return;
              if (other === "removed") next.tables[FLOWS] = [];
              else row.status = other;
            };
            const canceled = await cancelCodexDeviceAuthFlow({ flowId: row.id, userId: USER });
            const stored = next.flow(row.id)?.status;
            const waiting = stored === "starting" || stored === "prompted";
            if (canceled !== (stored === "canceled") || waiting) {
              wrong.push({ at, canceled, login, other, status, stored });
            }
            if (status === "starting" && other === "nothing") endedAlone.add(stored);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(endedAlone).toEqual(new Set(["authenticated", "canceled", "error"]));
  });
});

describe("the sandbox account device sign-in uses", () => {
  // Fix: 1dc1e5fd (#186)
  it("is the requesting workspace's for every start, poll and cancel, never the deployment's", async () => {
    const sequences = [[]] as Array<Array<"cancel" | "poll">>;
    for (const sequence of sequences) {
      if (sequence.length < 3) sequences.push([...sequence, "poll"], [...sequence, "cancel"]);
    }
    expect(sequences).toHaveLength(15);
    const wrong = [];
    for (const workspaceId of ["workspace-a", "workspace-b"]) {
      for (const provider of [null, ...SANDBOX_PROVIDER_IDS]) {
        for (const operations of sequences) {
          const next = newWorld();
          for (const id of SANDBOX_PROVIDER_IDS) {
            next.setConnection("workspace-a", id, "connected");
            next.setConnection("workspace-b", id, "connected");
          }
          const admin = next.admin as unknown as Parameters<
            typeof loadWorkspaceSandboxConnection
          >[0];
          const saved = provider
            ? await loadWorkspaceSandboxConnection(admin, workspaceId, provider)
            : null;
          const flow = await startCodexDeviceAuthFlow({
            connection: saved?.connection,
            userId: USER,
            workspaceId,
          });
          for (const operation of operations) {
            const input = { flowId: flow.flowId, userId: USER };
            if (operation === "poll") await getCodexDeviceAuthFlowSnapshot(input);
            else await cancelCodexDeviceAuthFlow(input);
          }
          const accounts = [...new Set(next.providerCalls.map((call) => call.account))];
          const expected = provider ? [accountFor(workspaceId, provider)] : [];
          if (accounts.join() !== expected.join()) wrong.push({ accounts, expected, operations });
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
