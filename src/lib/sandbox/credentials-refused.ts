import type { SandboxProvider } from "./types";

/**
 * The provider answered but refused the connection's credentials, for example
 * because the key was revoked or expired. Outages and timeouts never use this
 * type. The message has the credentials removed.
 */
export class SandboxCredentialsRefusedError extends Error {
  constructor(
    readonly provider: SandboxProvider,
    message: string,
  ) {
    super(message);
    this.name = "SandboxCredentialsRefusedError";
  }
}
