import { describe, expect, it } from "vitest";

import { isRunEnvironmentName } from "./run-environment-policy";

describe("isRunEnvironmentName", () => {
  it.each([
    "DATABASE_URL",
    "STRIPE_SECRET_KEY",
    "NEXT_PUBLIC_APP_URL",
    "AWS_ACCESS_KEY_ID",
    "_PRIVATE",
  ])("passes %s to runs", (name) => expect(isRunEnvironmentName(name)).toBe(true));

  it.each([
    // Wallie's own Linear key, process and shell control.
    "LINEAR_API_KEY",
    "PATH",
    "HOME",
    "TMPDIR",
    "BASH_ENV",
    "SHELLOPTS",
    "IFS",
    "CI",
    "NODE_OPTIONS",
    // Network proxy and TLS trust.
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    // Prefixes: Wallie, loader, git and GitHub, agent CLIs and provider keys.
    "WALLIE_RUN_ENV_FILE",
    "LD_PRELOAD",
    "DYLD_INSERT_LIBRARIES",
    "GIT_ASKPASS",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "SSH_AUTH_SOCK",
    "XDG_CONFIG_HOME",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
    "OPENCODE_CONFIG",
    "CURSOR_API_KEY",
    "PI_TELEMETRY",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
    "NPM_CONFIG_REGISTRY",
  ])("never passes reserved name %s", (name) => expect(isRunEnvironmentName(name)).toBe(false));

  it.each(["1PASSWORD", "lower_case", "WITH-DASH", "", "A B"])(
    "never passes malformed name %j",
    (name) => expect(isRunEnvironmentName(name)).toBe(false),
  );
});
