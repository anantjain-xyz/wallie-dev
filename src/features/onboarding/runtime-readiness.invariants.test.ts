import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  onboardingData,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";
import {
  buildRuntimeReadiness,
  buildVerifyChecklist,
  capabilityCheckMatchesCurrentSetup,
  type VerifyChecklistMode,
} from "@/features/onboarding/runtime-readiness";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import { setupCheckStatus } from "@/features/onboarding/setup-check-status";
import type { AgentProvider } from "@/lib/agent-config/contracts";
import type { OnboardingSetupHealth, WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";

const providers = ["vercel", "e2b", "daytona"] as const;
const namesAProvider = /vercel|e2b|daytona/i;
const bools = [false, true];

type SandboxHealth = OnboardingSetupHealth["sandboxConnection"];

/** The verify checklist, by item id, for the fixture workspace with some facts replaced. */
function checklist({
  completed = [],
  health = {},
  mode = "onboarding",
  skipped = [],
}: {
  completed?: WorkspaceOnboardingStep[];
  health?: Partial<OnboardingSetupHealth>;
  mode?: VerifyChecklistMode;
  skipped?: WorkspaceOnboardingStep[];
}) {
  const data = verificationData();
  const setupHealth = { ...data.setupHealth, ...health };
  const onboarding = { ...data.onboarding, completedSteps: completed, skippedSteps: skipped };
  const items = buildVerifyChecklist({
    agentConfig: data.agentConfig,
    health: setupHealth,
    mode,
    onboarding,
  });
  return {
    context: { onboarding, setupHealth },
    item: (id: (typeof items)[number]["id"]) => items.find((item) => item.id === id)!,
    items,
  };
}

function sandboxHealth(overrides: Partial<SandboxHealth> = {}): SandboxHealth {
  return { ...verificationData().setupHealth.sandboxConnection, ...overrides };
}

/** What a row shows: its own label and tone, or the two-state default. */
function shownStatus(item: { passed: boolean; statusLabel?: string; statusTone?: string }) {
  return [
    item.statusLabel ?? (item.passed ? "Ready" : "Blocked"),
    item.statusTone ?? (item.passed ? "success" : "warning"),
  ];
}

describe("agent credential readiness", () => {
  const instant = fc.option(
    fc.constantFrom("2026-05-16T18:00:00.000Z", "2020-01-01T00:00:00.000Z"),
  );

  // Fix: c66b4dc7 (#114)
  it("says a credential is saved exactly when it is connected, and to reconnect exactly when it expired, whatever its dates and type", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<AgentProvider>("codex", "claude-code", "cursor", "opencode", "pi"),
        fc.constantFrom("connected", "expired", "reconnect", "missing"),
        fc.record({ checkedAt: fc.constantFrom("2026-01-01T00:00:00.000Z"), updatedAt: instant }),
        fc.record({
          accountEmail: fc.option(fc.constant("ana@example.com")),
          credentialType: fc.option(fc.constant("codex_access_token" as const)),
          expiresAt: instant,
          reconnectReason: fc.option(fc.constant("revoked")),
        }),
        (provider, state, dates, details) => {
          const connected = state === "connected";
          const expires = provider === "codex" || provider === "cursor";
          const keyStatus = connected ? ("connected" as const) : ("missing" as const);
          const signIn = {
            ...dates,
            ...details,
            connected,
            reconnectRequired: state === "reconnect",
            status: state === "expired" ? ("expired" as const) : keyStatus,
          };
          const apiKey = { ...dates, connected, status: keyStatus };
          const { requirements } = buildRuntimeReadiness({
            agentConfig: { agent_provider: provider },
            claudeCodeConnection: apiKey,
            codexConnection: signIn,
            cursorConnection: signIn,
            openCodeConnection: {
              ...apiKey,
              providers: connected
                ? ["openrouter", "anthropic", "openai"].map((providerId) => ({
                    providerId,
                    updatedAt: "2026-01-01T00:00:00.000Z",
                  }))
                : [],
            },
            primaryRepositoryId: null,
            repositorySetup: { configured: false, repositoryId: null, status: "placeholder" },
          });
          const credential = requirements.find(({ id }) => id.endsWith("connection"))!;
          expect({
            passed: credential.passed,
            saysReconnect: /^Reconnect /u.test(credential.detail),
            saysSaved: /^Your .* (has|is saved)/u.test(credential.detail),
          }).toEqual({
            passed: connected,
            saysReconnect: expires && (state === "expired" || state === "reconnect"),
            saysSaved: connected,
          });
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("sandbox capability check item", () => {
  const states = [
    { check: null, label: "Not started", row: "needs-action", tone: "neutral" },
    { check: "running", label: "Running", row: "checking", tone: "accent" },
    { check: "success", label: "Ready", row: "done", tone: "success" },
    { check: "error", label: "Failed", row: "failed", tone: "danger" },
    // A check that passed on an earlier connection.
    { check: "stale", label: "Stale", row: "needs-action", tone: "warning" },
  ] as const;
  const checkIn = (state: (typeof states)[number]["check"]) =>
    state === "stale"
      ? { ...verificationCheck(), sandboxConnectionRevision: "earlier-revision" }
      : state && verificationCheck(state);
  const noRepository: OnboardingSetupHealth["primaryRepositoryProfile"] = {
    configured: false,
    fullName: null,
    repositoryId: null,
    status: "missing",
  };

  // Fix: 99c42313 (#153)
  it("gives every check state its own label, tone and row status, and says Blocked only without a sandbox connection", () => {
    for (const mode of ["onboarding", "settings"] as const) {
      for (const state of states) {
        for (const connected of bools) {
          for (const hasRepository of bools) {
            const { context, item } = checklist({
              health: {
                latestSandboxCapabilityCheck: checkIn(state.check),
                sandboxConnection: sandboxHealth({
                  connected,
                  status: connected ? "connected" : "missing",
                }),
                ...(hasRepository ? {} : { primaryRepositoryProfile: noRepository }),
              },
              mode,
            });
            const sandbox = item("sandbox");
            const input = `${mode}, ${state.check}, connected ${connected}, repository ${hasRepository}`;
            expect(shownStatus(sandbox), input).toEqual(
              !connected
                ? ["Blocked", "warning"]
                : hasRepository
                  ? [state.label, state.tone]
                  : ["Unavailable", "neutral"],
            );
            if (connected && hasRepository) {
              expect(setupCheckStatus(sandbox, context, []), input).toBe(state.row);
            }
          }
        }
      }
    }
  });

  // Fix: 64c6af30 (#303)
  it("names no sandbox provider while the default one isn't connected, whichever it is and whatever was checked before", () => {
    for (const mode of ["onboarding", "settings"] as const) {
      for (const provider of providers) {
        for (const status of ["missing", "error"] as const) {
          for (const { check } of states) {
            const settings = settingsWith(provider, {
              enabled: true,
              status: status === "error" ? "error" : null,
            });
            const latest = checkIn(check);
            const { item } = checklist({
              health: {
                latestSandboxCapabilityCheck: latest && { ...latest, sandboxProvider: provider },
                sandboxConnection: deriveActiveSandboxConnectionHealth(settings),
              },
              mode,
            });
            expect(item("sandbox").passed).toBe(false);
            expect(item("sandbox").detail, `${provider} ${status}`).not.toMatch(namesAProvider);
          }
        }
      }
    }
  });
});

/** Settings whose default is `provider`, with one saved connection (or none when status is null). */
function settingsWith(
  provider: (typeof providers)[number],
  connection: { enabled: boolean; revision?: string; status: "connected" | "error" | null },
): SandboxSettingsResponse {
  const base = onboardingData().sandboxSettings;
  const saved = {
    connectionRevision: connection.revision ?? "revision-1",
    lastValidatedAt: null,
    lastValidationError: null,
    status: connection.status ?? ("error" as const),
    updatedAt: "2026-05-16T18:00:00.000Z",
    workspaceId: "workspace-1",
  };
  const has = (id: (typeof providers)[number]) => connection.status !== null && id === provider;
  return {
    ...base,
    activeProvider: provider,
    connections: {
      daytona: has("daytona")
        ? { ...saved, apiKeyPreview: null, apiUrl: "https://example.com", target: null }
        : null,
      e2b: has("e2b") ? { ...saved, apiKeyPreview: null, template: null } : null,
      vercel: has("vercel")
        ? { ...base.connections.vercel!, ...saved } // Same team and project for every revision.
        : null,
    },
    enabledProviders: providers.filter((id) => id !== provider || connection.enabled),
  };
}

/** Whether a check counts as passed evidence, in both places that decide it. */
function verifies(check: SandboxCapabilityCheckState, sandboxConnection: SandboxHealth) {
  const health = { latestSandboxCapabilityCheck: check, sandboxConnection };
  return {
    currentSetup: capabilityCheckMatchesCurrentSetup({
      ...verificationData().setupHealth,
      ...health,
    }),
    verifyItem: checklist({ health }).item("sandbox").passed,
  };
}

describe("sandbox check evidence", () => {
  // Fix: a3308726 (#919)
  it("matches a check to a connection only when both recorded the same revision, so unknown never matches unknown", () => {
    const revisions = [null, undefined, "revision-1", "revision-2"];
    for (const provider of providers) {
      for (const checkedProvider of [...providers, null]) {
        for (const recorded of revisions) {
          for (const current of [null, "revision-1", "revision-2"]) {
            const expected =
              checkedProvider === provider && typeof recorded === "string" && recorded === current;
            expect(
              verifies(
                {
                  ...verificationCheck(),
                  sandboxConnectionRevision: recorded,
                  sandboxProvider: checkedProvider,
                },
                sandboxHealth({ connected: true, connectionRevision: current, provider }),
              ),
              `${checkedProvider}@${recorded} against ${provider}@${current}`,
            ).toEqual({ currentSetup: expected, verifyItem: expected });
          }
        }
      }
    }
  });

  // Fix: a3308726 (#919)
  it("drops a check once the default connection has another revision, status or provider or is disabled, even with the same team and project", () => {
    const connections = providers.flatMap((provider) =>
      ["revision-1", "revision-2"].flatMap((revision) =>
        (["connected", "error"] as const).flatMap((status) =>
          bools.map((enabled) => ({ enabled, provider, revision, status })),
        ),
      ),
    );
    const usable = connections.filter(({ enabled, status }) => enabled && status === "connected");
    for (const checked of usable) {
      const check = {
        ...verificationCheck(),
        sandboxConnectionRevision: checked.revision,
        sandboxProvider: checked.provider,
      };
      for (const now of connections) {
        const health = deriveActiveSandboxConnectionHealth(settingsWith(now.provider, now));
        expect(
          verifies(check, health),
          `checked ${JSON.stringify(checked)}, now ${JSON.stringify(now)}`,
        ).toEqual({ currentSetup: checked === now, verifyItem: checked === now });
      }
    }
  });
});

describe("setup step items", () => {
  const tracked = ["pipeline", "linear", "runtime"] as const;

  // Fix: 12218569 (#211)
  it("labels every unfinished step Not finished in neutral, never Blocked, however ready its setup is", () => {
    const outcomes = ["completed", "skipped", "unfinished"] as const;
    for (const pipeline of outcomes) {
      for (const linear of outcomes) {
        for (const runtime of outcomes) {
          for (const configured of bools) {
            const state = { linear, pipeline, runtime };
            const { setupHealth } = verificationData();
            const { item } = checklist({
              completed: tracked.filter((step) => state[step] === "completed"),
              health: {
                agentConfig: { ...setupHealth.agentConfig, configured },
                defaultPipeline: { ...setupHealth.defaultPipeline, configured },
                linearKey: { ...setupHealth.linearKey, configured },
              },
              skipped: tracked.filter((step) => state[step] === "skipped"),
            });
            for (const id of tracked) {
              // The pipeline step can't be skipped.
              const done =
                state[id] === "completed" || (state[id] === "skipped" && id !== "pipeline");
              expect(
                shownStatus(item(id)),
                `${id} of ${JSON.stringify(state)}, ready ${configured}`,
              ).toEqual(done ? ["Done", "success"] : ["Not finished", "neutral"]);
            }
          }
        }
      }
    }
  });

  // Fix: e54f5b5c (#1271)
  it("passes Linear in Settings exactly when a key is saved or the step was skipped, and shows it done only with a key in both checklists", () => {
    for (const configured of bools) {
      for (const completed of [[], ["linear"]] satisfies WorkspaceOnboardingStep[][]) {
        for (const skipped of [[], ["linear"]] satisfies WorkspaceOnboardingStep[][]) {
          const linearKey = {
            ...verificationData().setupHealth.linearKey,
            configured,
          };
          const input = `key ${configured}, completed ${completed}, skipped ${skipped}`;
          const view = (mode: VerifyChecklistMode) => {
            const { context, item } = checklist({
              completed,
              health: { linearKey },
              mode,
              skipped,
            });
            const linear = item("linear");
            return { ...linear, status: setupCheckStatus(linear, context, []) };
          };
          const settings = view("settings");
          const onboarding = view("onboarding");
          expect(settings.passed, input).toBe(configured || skipped.length > 0);
          expect(settings.status, input).toBe(
            configured ? "done" : skipped.length ? "skipped" : "needs-action",
          );
          if (settings.passed && onboarding.passed) {
            expect(onboarding.status, input).toBe(settings.status);
          }
          if (!configured) expect(onboarding.status, input).not.toBe("done");
        }
      }
    }
  });

  // Fix: e54f5b5c (#1271)
  it("counts pipeline stages in Settings with the singular noun and verb exactly at one", () => {
    for (let stageCount = 0; stageCount <= 120; stageCount += 1) {
      const { item } = checklist({
        health: {
          defaultPipeline: { configured: true, pipelineId: "p", stageCount, status: "ready" },
        },
        mode: "settings",
      });
      const [, count, noun, verb] = /^(\d+) pipeline (\w+) (\w+) /u.exec(item("pipeline").detail)!;
      expect([Number(count), noun, verb]).toEqual(
        stageCount === 1 ? [1, "stage", "is"] : [stageCount, "stages", "are"],
      );
    }
  });
});
