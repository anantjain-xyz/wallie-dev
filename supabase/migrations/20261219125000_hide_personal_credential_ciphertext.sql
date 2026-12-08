-- Hide personal agent credential ciphertext from browser-reachable roles.
--
-- The baseline granted `authenticated` table-wide SELECT on the personal
-- credential tables. RLS limited that to the caller's own row, but every
-- column was readable, including the encrypted secret, from any script running
-- in the user's browser session. Mirror the workspace sandbox connection
-- tables: no table-level SELECT for `authenticated`, only column-level SELECT
-- on every non-ciphertext column.
--
-- Application reads of these tables (status previews, decryption loaders,
-- removal) all go through the service-role client after verifying the caller,
-- so no deployed request depends on the revoked privilege.
--
-- RLS policies, DELETE, and service_role privileges are intentionally left
-- unchanged. Every statement is idempotent: revoking a table-level privilege
-- also clears column privileges of the same kind, and the grants below then
-- restore exactly the intended column set.

-- Codex ------------------------------------------------------------------

revoke all on table public.user_codex_credentials from public, anon;
revoke select, insert, update, truncate, references, trigger
  on table public.user_codex_credentials from authenticated;
grant delete on table public.user_codex_credentials to authenticated;
grant select (
  user_id, credential_type, access_token_expires_at, scope, account_id,
  account_email, credential_version, auth_cache_last_refresh,
  auth_reconnect_required, auth_reconnect_reason, created_at, updated_at,
  credential_generation
) on table public.user_codex_credentials to authenticated;

-- Claude Code ------------------------------------------------------------

revoke all on table public.user_claude_code_credentials from public, anon;
revoke select, insert, update, truncate, references, trigger
  on table public.user_claude_code_credentials from authenticated;
grant delete on table public.user_claude_code_credentials to authenticated;
grant select (user_id, created_at, updated_at, credential_generation)
  on table public.user_claude_code_credentials to authenticated;

-- Cursor -----------------------------------------------------------------

revoke all on table public.user_cursor_credentials from public, anon;
revoke select, insert, update, truncate, references, trigger
  on table public.user_cursor_credentials from authenticated;
grant delete on table public.user_cursor_credentials to authenticated;
grant select (
  user_id, account_email, api_key_expires_at, reconnect_required,
  reconnect_reason, created_at, updated_at, credential_generation
) on table public.user_cursor_credentials to authenticated;

-- OpenCode Zen -----------------------------------------------------------

revoke all on table public.user_opencode_credentials from public, anon;
revoke select, insert, update, truncate, references, trigger
  on table public.user_opencode_credentials from authenticated;
grant delete on table public.user_opencode_credentials to authenticated;
grant select (user_id, created_at, updated_at, credential_generation)
  on table public.user_opencode_credentials to authenticated;

-- OpenCode providers -----------------------------------------------------

revoke all on table public.user_opencode_provider_credentials from public, anon;
revoke select, insert, update, truncate, references, trigger
  on table public.user_opencode_provider_credentials from authenticated;
grant delete on table public.user_opencode_provider_credentials to authenticated;
grant select (user_id, provider_id, created_at, updated_at, credential_generation)
  on table public.user_opencode_provider_credentials to authenticated;
