export const CODEX_CREDENTIAL_TYPES = [
  "chatgpt_auth_json",
  "codex_access_token",
  "platform_api_key",
] as const;

export type CodexCredentialType = (typeof CODEX_CREDENTIAL_TYPES)[number];

interface BaseCodexCredential {
  expiresAt: string | null;
  secret: string;
  userId?: string;
}

export interface ChatGptCodexCredential extends BaseCodexCredential {
  authCacheLastRefresh: string | null;
  credentialGeneration: string;
  credentialVersion: number;
  reconnectReason: string | null;
  reconnectRequired: boolean;
  type: "chatgpt_auth_json";
  userId: string;
}

export interface CodexAccessTokenCredential extends BaseCodexCredential {
  type: "codex_access_token";
}

export interface PlatformApiKeyCredential extends BaseCodexCredential {
  expiresAt: null;
  type: "platform_api_key";
}

export type CodexCredential =
  | ChatGptCodexCredential
  | CodexAccessTokenCredential
  | PlatformApiKeyCredential;

export interface CodexAuthJsonMetadata {
  accountEmail: string | null;
  accountId: string | null;
  lastRefresh: string | null;
}

export interface CodexChatGptAuthStore {
  loadChatGptAuth(input: { userId: string }): Promise<ChatGptCodexCredential>;
  markChatGptAuthReconnectRequired(input: {
    previousCredentialGeneration: string;
    previousCredentialVersion: number;
    reason: string;
    userId: string;
  }): Promise<void>;
  persistChatGptAuthJson(input: {
    authJson: string;
    metadata: CodexAuthJsonMetadata;
    previousCredentialGeneration: string;
    previousCredentialVersion: number;
    userId: string;
  }): Promise<boolean>;
}

export interface CodexCredentialStatusRow {
  access_token_expires_at: string | null;
  account_email: string | null;
  auth_cache_last_refresh: string | null;
  auth_reconnect_reason: string | null;
  auth_reconnect_required: boolean;
  credential_type: string;
  updated_at: string;
}

export interface CodexCredentialConnectionStatus {
  accountEmail: string | null;
  authCacheLastRefresh: string | null;
  connected: boolean;
  credentialType: CodexCredentialType;
  expired: boolean;
  expiresAt: string | null;
  reconnectReason: string | null;
  reconnectRequired: boolean;
  updatedAt: string;
}

export function mapCodexCredentialConnectionStatus(
  row: CodexCredentialStatusRow,
): CodexCredentialConnectionStatus {
  if (!isCodexCredentialType(row.credential_type)) {
    throw new Error("The saved Codex credential type is not supported.");
  }

  const credentialType = row.credential_type;
  const expired = credentialExpired(row.access_token_expires_at);
  const reconnectRequired = credentialType === "chatgpt_auth_json" && row.auth_reconnect_required;

  return {
    accountEmail: row.account_email,
    authCacheLastRefresh: row.auth_cache_last_refresh,
    connected: !expired && !reconnectRequired,
    credentialType,
    expired,
    expiresAt: row.access_token_expires_at,
    reconnectReason: row.auth_reconnect_reason,
    reconnectRequired,
    updatedAt: row.updated_at,
  };
}

export function credentialExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const expiresAtMs = new Date(expiresAt).getTime();
  return Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
}

export function isCodexCredentialType(value: string): value is CodexCredentialType {
  return CODEX_CREDENTIAL_TYPES.includes(value as CodexCredentialType);
}

export function codexCredentialTypeLabel(type: CodexCredentialType): string {
  switch (type) {
    case "chatgpt_auth_json":
      return "ChatGPT subscription";
    case "codex_access_token":
      return "Codex access token (Business/Enterprise)";
    case "platform_api_key":
      return "OpenAI API key";
  }
}
export const CHATGPT_CODEX_PAYMENT_REQUIRED_MESSAGE =
  "OpenAI rejected the ChatGPT Codex sign-in with 402 Payment Required. Use a ChatGPT account with Codex access, or connect a Codex access token or OpenAI API key instead.";
export const SANDBOX_PAYMENT_REQUIRED_MESSAGE =
  "Wallie could not use the Codex sign-in sandbox because the sandbox provider returned 402 Payment Required. Check its billing and credentials, or connect Codex with a Codex access token or OpenAI API key for now.";
/** A sign-in sandbox that didn't start or answer within its bound. Retrying is safe. */
export const SANDBOX_TIMEOUT_MESSAGE =
  "The Codex sign-in sandbox didn’t respond in time, so Wallie stopped waiting. Start ChatGPT sign-in again.";
