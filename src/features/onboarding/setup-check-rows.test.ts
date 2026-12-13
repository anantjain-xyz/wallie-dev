import { describe, expect, it } from "vitest";

import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import { verificationCheck, verificationData } from "@/features/onboarding/fixtures";
import {
  SETUP_CHECK_STATUS_LABELS,
  SETUP_CHECK_STATUS_VALUES,
} from "@/components/shared/setup-check-table";
import {
  buildSetupCheckRows,
  getSetupCheckAction,
  type SetupCheckRow,
} from "@/features/onboarding/setup-check-rows";
import {
  SETUP_CHECK_DEPENDENCIES,
  SETUP_CHECK_LABELS,
  SETUP_CHECK_STATUS_TONES,
  describeSetupCheckWaiting,
  type SetupCheckId,
} from "@/features/onboarding/setup-check-status";
import {
  getSetupVerificationChecklist,
  getVerificationRecovery,
  getVerificationRunLabel,
} from "@/features/onboarding/verification-presentation";

const expiredCodexCredential =
  "The saved Codex credential has expired. Update the Codex credential in Settings.";

function rowsById(
  data: WorkspaceOnboardingData,
  ...args: [Parameters<typeof buildSetupCheckRows>[1]?]
) {
  return Object.fromEntries(
    buildSetupCheckRows(data, ...args).map((row) => [row.id, row]),
  ) as Record<SetupCheckId, SetupCheckRow>;
}

/** Verified setup: every check passes; Linear was skipped. */
function verifiedData() {
  const data = verificationData();
  data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("success");
  return data;
}

/** Everything passes except the sandbox capability check, which hasn't run. */
function readyToVerifyData() {
  return verificationData();
}

function withoutGitHub(data: WorkspaceOnboardingData) {
  data.setupHealth.githubInstallation = {
    ...data.setupHealth.githubInstallation,
    connected: false,
    installationId: null,
    status: "missing",
    targetName: null,
  };
  data.github.installation = null;
  return data;
}

function withSandboxConnectionError(data: WorkspaceOnboardingData) {
  const vercel = data.sandboxSettings.connections.vercel;
  if (!vercel) throw new Error("fixture has no Vercel connection");
  data.sandboxSettings = {
    ...data.sandboxSettings,
    connections: { ...data.sandboxSettings.connections, vercel: { ...vercel, status: "error" } },
  };
  data.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(data.sandboxSettings);
  return data;
}

function withoutSandboxConnection(data: WorkspaceOnboardingData) {
  data.sandboxSettings = {
    ...data.sandboxSettings,
    connections: { daytona: null, e2b: null, vercel: null },
  };
  data.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(data.sandboxSettings);
  return data;
}

/** The action label the Verify step's main button shows for the first unpassed check. */
function mainButtonLabel(data: WorkspaceOnboardingData) {
  const firstBlocker = getSetupVerificationChecklist(data).find((item) => !item.passed);
  if (!firstBlocker) return null;
  return (
    getVerificationRecovery(data, firstBlocker)?.action ??
    getVerificationRunLabel(data, firstBlocker)
  );
}

describe("setup check row model", () => {
  it("names every status, tone, and shared status value", () => {
    expect(SETUP_CHECK_STATUS_LABELS).toEqual({
      checking: "Checking",
      done: "Done",
      failed: "Failed",
      "needs-action": "Needs action",
      skipped: "Skipped",
      waiting: "Waiting",
    });
    expect(SETUP_CHECK_STATUS_TONES).toEqual({
      checking: "accent",
      done: "success",
      failed: "danger",
      "needs-action": "warning",
      skipped: "neutral",
      waiting: "neutral",
    });
    expect(SETUP_CHECK_STATUS_VALUES).toEqual({
      checking: "running",
      done: "complete",
      failed: "failed",
      "needs-action": "needs_attention",
      skipped: "skipped",
      waiting: "upcoming",
    });
  });

  it("keeps a static dependency map: repository rows wait on GitHub, the sandbox check on all", () => {
    const ids = Object.keys(SETUP_CHECK_LABELS) as SetupCheckId[];
    expect(SETUP_CHECK_DEPENDENCIES["repository-profile"]).toEqual(["github"]);
    expect(SETUP_CHECK_DEPENDENCIES["repository-setup"]).toEqual(["github"]);
    expect([...SETUP_CHECK_DEPENDENCIES.sandbox].sort()).toEqual(
      ids.filter((id) => id !== "sandbox").sort(),
    );
    for (const id of ids) {
      if (id === "sandbox" || id.startsWith("repository-")) continue;
      expect(SETUP_CHECK_DEPENDENCIES[id], id).toEqual([]);
    }
  });

  it("uses provider-neutral row names", () => {
    const rows = buildSetupCheckRows(verifiedData());
    expect(rows.map((row) => [row.id, row.label])).toEqual([
      ["github", "GitHub"],
      ["repository-profile", "Repository profile"],
      ["repository-setup", "Repository setup"],
      ["pipeline", "Pipeline"],
      ["linear", "Linear (optional)"],
      ["sandbox-connection", "Sandbox"],
      ["runtime", "Agent settings"],
      ["provider-credentials", "Agent access"],
      ["sandbox", "Sandbox check"],
    ]);
    for (const row of rows) expect(row.label).not.toMatch(/vercel|e2b|daytona/i);
  });

  it("marks a verified setup done, with the skipped Linear step skipped and no actions", () => {
    const data = verifiedData();
    const rows = buildSetupCheckRows(data);

    expect(rows.map((row) => [row.id, row.status])).toEqual([
      ["github", "done"],
      ["repository-profile", "done"],
      ["repository-setup", "done"],
      ["pipeline", "done"],
      ["linear", "skipped"],
      ["sandbox-connection", "done"],
      ["runtime", "done"],
      ["provider-credentials", "done"],
      ["sandbox", "done"],
    ]);
    for (const row of rows) {
      expect(row.action).toBeNull();
      expect(row.waitingOn).toEqual([]);
      expect(row.statusLabel).toBe(SETUP_CHECK_STATUS_LABELS[row.status]);
      expect(row.statusTone).toBe(SETUP_CHECK_STATUS_TONES[row.status]);
      expect(row.statusValue).toBe(SETUP_CHECK_STATUS_VALUES[row.status]);
    }
    expect(mainButtonLabel(data)).toBeNull();
  });

  it("carries setup facts in done descriptions", () => {
    const rows = rowsById(verifiedData());
    expect(rows.github.description).toBe("Connected to wallie.");
    expect(rows["repository-profile"].description).toBe("acme/repo-a");
    expect(rows["repository-setup"].description).toBe("Wallie skills are ready in acme/repo-a.");
    expect(rows.pipeline.description).toBe("1 saved stage.");
    expect(rows["sandbox-connection"].description).toBe(
      "Connected to Vercel Sandbox (wallie-sandboxes).",
    );
    expect(rows.runtime.description).toBe("Codex · gpt-5.6-sol");
    expect(rows.linear.description).toBe("Linear isn’t connected. You can start from a prompt.");
  });

  it("keeps the checklist items and their statusLabel strings unchanged", () => {
    const data = verifiedData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    const checklist = getSetupVerificationChecklist(data);
    const rows = buildSetupCheckRows(data, { checklist });

    expect(rows.map((row) => row.item)).toEqual(checklist);
    expect(rows.find((row) => row.id === "sandbox")?.item.statusLabel).toBe("Failed");
    expect(rows.find((row) => row.id === "pipeline")?.item.statusLabel).toBe("Done");
  });

  describe("sandbox capability check", () => {
    it("needs action before the first check, and runs verification from the Verify step", () => {
      const data = readyToVerifyData();
      const row = rowsById(data).sandbox;

      expect(row).toMatchObject({
        action: { kind: "run-verification", label: "Verify setup", step: "verify" },
        description: "Run a sandbox capability check for the selected repository.",
        status: "needs-action",
        statusLabel: "Needs action",
        waitingOn: [],
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("offers Verify again when the previous check doesn't match the current setup", () => {
      const data = readyToVerifyData();
      data.setupHealth.latestSandboxCapabilityCheck = {
        ...verificationCheck("success"),
        sandboxConnectionRevision: "revision-old",
      };
      const row = rowsById(data).sandbox;

      expect(row.item.statusLabel).toBe("Stale");
      expect(row).toMatchObject({
        action: { kind: "run-verification", label: "Verify again", step: "verify" },
        status: "needs-action",
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("is checking, without an action, while the current check runs", () => {
      const data = readyToVerifyData();
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
      const row = rowsById(data).sandbox;

      expect(row).toMatchObject({
        action: null,
        description: "Sandbox capability check is still running.",
        status: "checking",
        statusLabel: "Checking",
        statusTone: "accent",
      });
    });

    it("is checking while a check for an earlier setup is still running", () => {
      const data = readyToVerifyData();
      data.setupHealth.latestSandboxCapabilityCheck = {
        ...verificationCheck("running"),
        sandboxConnectionRevision: "revision-old",
      };
      const row = rowsById(data).sandbox;

      expect(row.item.statusLabel).toBe("Stale");
      expect(row).toMatchObject({
        action: null,
        description: "The previous check is still running. Verify again when it finishes.",
        status: "checking",
      });
    });

    it("is checking while a new check is starting", () => {
      const row = rowsById(readyToVerifyData(), { verificationStarting: true }).sandbox;

      expect(row).toMatchObject({
        action: null,
        description: "Checking the repository, agent, and sandbox.",
        status: "checking",
      });
    });

    it("fails with a retry action when the last check didn't pass", () => {
      const data = readyToVerifyData();
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
      const row = rowsById(data).sandbox;

      expect(row).toMatchObject({
        action: { kind: "run-verification", label: "Retry verification", step: "verify" },
        description: "The last sandbox check didn’t pass. Review its result before trying again.",
        status: "failed",
        statusLabel: "Failed",
        statusTone: "danger",
        statusValue: "failed",
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("sends an expired agent credential to the Agent step", () => {
      const data = readyToVerifyData();
      data.setupHealth.latestSandboxCapabilityCheck = {
        ...verificationCheck("error"),
        errorText: expiredCodexCredential,
      };
      const row = rowsById(data).sandbox;

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Review agent access", step: "runtime" },
        description: "Reconnect your agent, then run the sandbox check again.",
        status: "failed",
        step: "verify",
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("retries verification once the agent credential changed after the failed check", () => {
      const data = readyToVerifyData();
      const check = { ...verificationCheck("error"), errorText: expiredCodexCredential };
      data.setupHealth.latestSandboxCapabilityCheck = check;
      data.setupHealth.codexConnection = {
        ...data.setupHealth.codexConnection,
        updatedAt: new Date(Date.parse(check.checkedAt) + 60_000).toISOString(),
      };
      const row = rowsById(data).sandbox;

      expect(row).toMatchObject({
        action: { kind: "run-verification", label: "Retry verification", step: "verify" },
        status: "failed",
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("waits on every other unpassed check, even with a running or failed result", () => {
      for (const status of ["running", "error"] as const) {
        const data = readyToVerifyData();
        data.onboarding = { ...data.onboarding, skippedSteps: [] };
        data.setupHealth.latestSandboxCapabilityCheck = verificationCheck(status);
        const row = rowsById(data).sandbox;

        expect(row, status).toMatchObject({
          action: null,
          status: "waiting",
          waitingOn: ["linear"],
        });
      }
    });
  });

  describe("GitHub and repository rows", () => {
    it("asks to connect GitHub and makes the repository rows wait on it", () => {
      const data = withoutGitHub(readyToVerifyData());
      const rows = rowsById(data);

      expect(rows.github).toMatchObject({
        action: { kind: "open-step", label: "Go to GitHub setup", step: "github" },
        status: "needs-action",
        statusLabel: "Needs action",
        statusTone: "warning",
      });
      expect(rows.github.action?.label).toBe(mainButtonLabel(data));
      // The repository rows pass in this fixture, so they stay done; only unpassed rows wait.
      expect(rows["repository-profile"].status).toBe("done");
      expect(rows.sandbox).toMatchObject({ status: "waiting", waitingOn: ["github"] });
    });

    it("lists only unpassed dependencies, in checklist order", () => {
      const data = withoutGitHub(readyToVerifyData());
      data.setupHealth.primaryRepositoryProfile = {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      };
      data.setupHealth.repositorySetup = {
        configured: false,
        repositoryId: null,
        status: "placeholder",
      };
      const rows = rowsById(data);

      for (const id of ["repository-profile", "repository-setup"] as const) {
        expect(rows[id], id).toMatchObject({
          action: null,
          status: "waiting",
          statusLabel: "Waiting",
          statusValue: "upcoming",
          waitingOn: ["github"],
        });
      }
      expect(rows.sandbox).toMatchObject({
        status: "waiting",
        waitingOn: ["github", "repository-profile", "repository-setup"],
      });
    });

    it("needs action on GitHub when no active repository is available", () => {
      const data = readyToVerifyData();
      data.github.repositories = data.github.repositories.map((repository) => ({
        ...repository,
        isArchived: true,
      }));
      const rows = rowsById(data);

      expect(rows.github).toMatchObject({
        action: { label: "Go to GitHub setup", step: "github" },
        status: "needs-action",
      });
      expect(rows.github.description).toMatch(/No active repositories/);
    });

    it("asks to save the repository profile once GitHub is connected", () => {
      const data = readyToVerifyData();
      data.setupHealth.primaryRepositoryProfile = {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      };
      const row = rowsById(data)["repository-profile"];

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Open repository setup", step: "repository" },
        status: "needs-action",
        waitingOn: [],
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("explains an open setup pull request", () => {
      const data = readyToVerifyData();
      data.setupHealth.repositorySetup = { ...data.setupHealth.repositorySetup, status: "pr_open" };
      const row = rowsById(data)["repository-setup"];

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Open repository setup", step: "repository" },
        description:
          "The repository’s setup pull request is still open. Merge it before verifying.",
        status: "needs-action",
      });
    });

    it("fails when Wallie couldn't prepare the repository", () => {
      const data = readyToVerifyData();
      data.setupHealth.repositorySetup = { ...data.setupHealth.repositorySetup, status: "error" };
      const row = rowsById(data)["repository-setup"];

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Open repository setup", step: "repository" },
        status: "failed",
      });
    });
  });

  describe("session setup rows", () => {
    it("asks to finish the pipeline step", () => {
      const data = readyToVerifyData();
      data.onboarding = {
        ...data.onboarding,
        completedSteps: data.onboarding.completedSteps.filter((step) => step !== "pipeline"),
      };
      const row = rowsById(data).pipeline;

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Review pipeline", step: "pipeline" },
        description: "Complete the pipeline step.",
        status: "needs-action",
      });
      expect(row.item.statusLabel).toBe("Not finished");
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("sends a workspace without a usable default pipeline to the pipeline step", () => {
      const data = readyToVerifyData();
      data.setupHealth.defaultPipeline = {
        configured: false,
        pipelineId: "pipeline-1",
        stageCount: 0,
        status: "missing",
      };
      const row = rowsById(data).pipeline;

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Open pipeline step", step: "pipeline" },
        description: "The current default pipeline has no stages.",
        status: "needs-action",
      });
      expect(row.item.statusLabel).toBe("Missing");
    });

    it("asks to connect or skip Linear", () => {
      const data = readyToVerifyData();
      data.onboarding = { ...data.onboarding, skippedSteps: [] };
      const row = rowsById(data).linear;

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Go to Linear setup", step: "linear" },
        description: "Connect and test Linear, or choose Skip Linear to use prompts.",
        status: "needs-action",
      });
      expect(row.action?.label).toBe(mainButtonLabel(data));
    });

    it("marks a connected Linear done", () => {
      const data = verifiedData();
      data.onboarding = {
        ...data.onboarding,
        completedSteps: [...data.onboarding.completedSteps, "linear"],
        skippedSteps: [],
      };
      // A saved key is enough: routing always has the workspace's default row.
      data.setupHealth.linearKey = { configured: true, status: "present", updatedAt: null };
      data.setupHealth.linearRouting = { configured: false, status: "missing", updatedAt: null };

      expect(rowsById(data).linear).toMatchObject({
        description: "Linear key and status routing are saved.",
        status: "done",
      });
    });
  });

  describe("execution access rows", () => {
    it("asks to connect a sandbox provider", () => {
      const data = withoutSandboxConnection(readyToVerifyData());
      const rows = rowsById(data);

      expect(rows["sandbox-connection"]).toMatchObject({
        action: { kind: "open-step", label: "Review sandbox connection", step: "sandbox" },
        description: "Connect a sandbox provider before running Wallie sessions.",
        status: "needs-action",
      });
      expect(rows["sandbox-connection"].action?.label).toBe(mainButtonLabel(data));
      expect(rows.sandbox).toMatchObject({ status: "waiting", waitingOn: ["sandbox-connection"] });
    });

    it("fails when the saved sandbox connection can't be validated", () => {
      const data = withSandboxConnectionError(readyToVerifyData());
      const row = rowsById(data)["sandbox-connection"];

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Review sandbox connection", step: "sandbox" },
        status: "failed",
      });
    });

    it("marks skipped agent settings skipped and saved defaults done", () => {
      const skipped = verifiedData();
      skipped.onboarding = {
        ...skipped.onboarding,
        completedSteps: skipped.onboarding.completedSteps.filter((step) => step !== "runtime"),
        skippedSteps: [...skipped.onboarding.skippedSteps, "runtime"],
      };
      skipped.setupHealth.agentConfig = { ...skipped.setupHealth.agentConfig, configured: false };
      expect(rowsById(skipped).runtime).toMatchObject({
        action: null,
        description: "Codex · gpt-5.6-sol (defaults)",
        status: "skipped",
        statusLabel: "Skipped",
      });

      const completedWithDefaults = verifiedData();
      completedWithDefaults.setupHealth.agentConfig = {
        ...completedWithDefaults.setupHealth.agentConfig,
        configured: false,
      };
      expect(rowsById(completedWithDefaults).runtime.status).toBe("done");
    });

    it("asks to finish the Agent step", () => {
      const data = readyToVerifyData();
      data.onboarding = {
        ...data.onboarding,
        completedSteps: data.onboarding.completedSteps.filter((step) => step !== "runtime"),
      };
      const row = rowsById(data).runtime;

      expect(row).toMatchObject({
        action: { kind: "open-step", label: "Review agent settings", step: "runtime" },
        description: "Save or skip agent settings. Agent access is checked separately.",
        status: "needs-action",
      });
    });

    it("asks to connect the agent when its credential is missing", () => {
      const data = readyToVerifyData();
      data.setupHealth.codexConnection = {
        ...data.setupHealth.codexConnection,
        connected: false,
        status: "missing",
      };
      const rows = rowsById(data);

      expect(rows["provider-credentials"]).toMatchObject({
        action: { kind: "open-step", label: "Review agent access", step: "runtime" },
        status: "needs-action",
      });
      expect(rows.sandbox.waitingOn).toEqual(["provider-credentials"]);
    });
  });

  it("follows server blockers from a refused completion", () => {
    const data = verifiedData();
    const checklist = getSetupVerificationChecklist(data, ["pipeline"]);
    const rows = Object.fromEntries(
      buildSetupCheckRows(data, { checklist }).map((row) => [row.id, row]),
    ) as Record<SetupCheckId, SetupCheckRow>;

    expect(rows.pipeline).toMatchObject({
      action: { kind: "open-step", label: "Review pipeline", step: "pipeline" },
      status: "needs-action",
    });
    expect(rows.pipeline.item.statusLabel).toBe("Blocked");
    // A passed row never waits: the capability check already succeeded.
    expect(rows.sandbox).toMatchObject({ status: "done", waitingOn: [] });
  });

  it("gives the first actionable row the main button's label", () => {
    const scenarios: Array<[string, WorkspaceOnboardingData]> = [
      ["no GitHub", withoutGitHub(readyToVerifyData())],
      ["no sandbox", withoutSandboxConnection(readyToVerifyData())],
      ["sandbox error", withSandboxConnectionError(readyToVerifyData())],
      ["ready to verify", readyToVerifyData()],
    ];
    const failedCheck = readyToVerifyData();
    failedCheck.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    scenarios.push(["failed check", failedCheck]);

    for (const [name, data] of scenarios) {
      const firstActionable = buildSetupCheckRows(data).find((row) => row.action);
      expect(firstActionable?.action?.label, name).toBe(mainButtonLabel(data));
    }
  });

  it("names the main button's run action for each check state", () => {
    const data = readyToVerifyData();
    const sandbox = () => getSetupVerificationChecklist(data).find((item) => item.id === "sandbox");

    expect(getVerificationRunLabel(data, sandbox())).toBe("Verify setup");
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("success");
    data.setupHealth.latestSandboxCapabilityCheck.sandboxConnectionRevision = "revision-old";
    expect(getVerificationRunLabel(data, sandbox())).toBe("Verify again");
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    expect(getVerificationRunLabel(data, sandbox())).toBe("Retry verification");
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
    expect(getVerificationRunLabel(data, sandbox())).toBe("Checking…");
  });

  it("has no action for a passed item", () => {
    const data = verifiedData();
    for (const item of getSetupVerificationChecklist(data)) {
      expect(getSetupCheckAction(data, item), item.id).toBeNull();
    }
  });
});

describe("describeSetupCheckWaiting", () => {
  it("lists the checks a row waits on by their row labels", () => {
    expect(describeSetupCheckWaiting([])).toBeNull();
    expect(describeSetupCheckWaiting(["github"])).toBe("Waiting on GitHub");
    expect(describeSetupCheckWaiting(["github", "sandbox-connection"])).toBe(
      "Waiting on GitHub and Sandbox",
    );
    expect(describeSetupCheckWaiting(["github", "repository-setup", "sandbox-connection"])).toBe(
      "Waiting on GitHub, Repository setup, and Sandbox",
    );
  });
});
