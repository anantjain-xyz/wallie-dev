import { describe, expect, it } from "vitest";

import { GITHUB_CONNECT_FAILURE_REASONS } from "@/features/github/connect-errors";
import { githubReturnFeedback } from "@/features/github/connection-presentation";
import type { WorkspaceGitHubData } from "@/features/github/data";

const installation: NonNullable<WorkspaceGitHubData["installation"]> = {
  appId: 123,
  id: "installation-1",
  installationId: 71,
  installationUrl: "https://github.com/settings/installations/71",
  permissions: {},
  suspended: false,
  targetName: "acme",
  targetType: "Organization",
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const generic =
  "Couldn’t finish connecting GitHub. Start again with Install GitHub App. If it keeps failing, ask the person who runs Wallie to check the server logs.";

describe("githubReturnFeedback", () => {
  it("returns nothing without a callback status", () => {
    expect(githubReturnFeedback(undefined, null)).toBeNull();
    expect(githubReturnFeedback("unexpected", installation, "not_org_admin")).toBeNull();
  });

  it("confirms a disconnect only once this workspace has no installation", () => {
    expect(githubReturnFeedback("disconnected", null)).toEqual({
      kind: "success",
      text: "GitHub is disconnected from this workspace and its repository settings were removed. Other workspaces linked to the same installation keep their access.",
    });
    expect(githubReturnFeedback("disconnected", installation)).toBeNull();
  });

  it("gives every failure reason its own actionable error", () => {
    const texts = GITHUB_CONNECT_FAILURE_REASONS.map((reason) => {
      const feedback = githubReturnFeedback("failed", null, reason);
      expect(feedback?.kind).toBe("error");
      expect(feedback?.text).not.toBe(generic);
      return feedback?.text;
    });
    expect(new Set(texts).size).toBe(GITHUB_CONNECT_FAILURE_REASONS.length);
  });

  it.each([
    ["denied", "GitHub didn’t grant access, so nothing was connected."],
    ["not_org_admin", "Only an owner of this GitHub organization can connect its installation."],
    [
      "workspace_has_other_installation",
      "To switch, use Disconnect in Workspace → Integrations → GitHub",
    ],
    ["github_unavailable", "GitHub didn’t respond in time."],
  ])("explains %s", (reason, text) => {
    expect(githubReturnFeedback("failed", null, reason)?.text).toContain(text);
  });

  it.each([
    undefined,
    null,
    "",
    "unknown",
    "<script>",
    "javascript:alert(1)",
    "repositories_unsynced",
  ])("falls back to the generic failure for an unlisted reason %j", (reason) => {
    expect(githubReturnFeedback("failed", null, reason)).toEqual({ kind: "error", text: generic });
  });

  it("reads the first value of a repeated reason parameter", () => {
    expect(githubReturnFeedback("failed", null, ["wrong_app", "denied"])?.text).toContain(
      "different GitHub App",
    );
  });

  it("reports a synced connection as success", () => {
    expect(githubReturnFeedback("connected", installation)).toEqual({
      kind: "success",
      text: "GitHub connected. Repositories synced.",
    });
  });

  it("points to Refresh repositories when the connection succeeded but sync did not", () => {
    expect(githubReturnFeedback("connected", installation, "repositories_unsynced")).toEqual({
      kind: "info",
      text: "GitHub connected, but Wallie couldn’t load its repositories yet. Use Refresh repositories to try again.",
    });
    // A failure reason never turns a connected return into an error, or vice versa.
    expect(githubReturnFeedback("connected", installation, "not_org_admin")?.kind).toBe("success");
  });

  it("does not claim success when the installation is missing or suspended", () => {
    for (const current of [null, { ...installation, suspended: true }]) {
      expect(githubReturnFeedback("connected", current, "repositories_unsynced")?.kind).toBe(
        "error",
      );
    }
  });

  it.each([
    ["config_missing", "needs a GitHub App"],
    ["invalid_state", "couldn’t verify the GitHub request, so nothing changed"],
  ])("keeps the %s message", (status, text) => {
    expect(githubReturnFeedback(status, null)?.text).toContain(text);
  });

  it("never sends someone who was linking to Install GitHub App", () => {
    const texts = [null, ...GITHUB_CONNECT_FAILURE_REASONS].map((reason) => {
      const feedback = githubReturnFeedback("link_failed", null, reason);
      expect(feedback?.kind).toBe("error");
      expect(feedback?.text).not.toContain("Start again with Install GitHub App");
      expect(feedback?.text).not.toContain("try Install GitHub App again");
      return feedback?.text;
    });
    expect(new Set(texts).size).toBe(texts.length);
    expect(githubReturnFeedback("invalid_state", null)?.text).not.toContain("Install GitHub App");
  });

  it.each([
    [null, "Couldn’t finish linking GitHub. Try Link again."],
    ["denied", "GitHub didn’t grant access, so nothing was linked. Try Link again"],
    ["not_org_admin", "Only an owner of this GitHub organization can link its installation."],
    ["github_unavailable", "Wait a minute, then try Link again."],
    ["installation_suspended", "This GitHub App installation is suspended."],
  ])("words the link failure %s as a link", (reason, text) => {
    expect(githubReturnFeedback("link_failed", null, reason)?.text).toContain(text);
  });

  it("tells a user GitHub listed nothing for what to do next", () => {
    expect(githubReturnFeedback("link_failed", null, "no_linkable_installations")?.text).toBe(
      "Your GitHub account doesn’t own or administer any installation of this app. Use Install GitHub App, or sign in to GitHub as the account or organization owner and find installations again.",
    );
  });

  it("points to the picker after GitHub lists installations, until one is linked", () => {
    expect(githubReturnFeedback("choose", null)).toEqual({
      kind: "info",
      text: "GitHub confirmed your account. Choose the installation to link under “Already installed on GitHub? Link it”.",
    });
    expect(githubReturnFeedback("choose", installation)).toBeNull();
  });
});
