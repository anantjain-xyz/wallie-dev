-- Migration: github_install_flow_picker
--
-- GitHub install flows learn two things.
--
-- 1. Which flow a row is. `kind` is 'install' for the GitHub install page
--    flow and 'link' for linking an installation that is already on GitHub.
--    The callback reads it to word a failure as a link ("Link") rather than an
--    install ("Install GitHub App"). Existing rows are install flows or, at
--    most ten minutes old, link flows that are reported with install wording.
--
-- 2. A post-OAuth picker for installations that no other workspace of the
--    user shows (an organization owner who did not install the App, or an
--    installation no workspace uses any more). A link flow may now start at
--    `pick`: the callback consumes that row before exchanging the OAuth code,
--    lists the installations of this App the user owns or administers, and
--    writes a new `choose` row (new state, new PKCE verifier) holding that
--    server-computed list in `installation_choices`. Choosing one moves that
--    row to `authorize` with the chosen installation_id, and the existing
--    authorize callback proves ownership again with a fresh OAuth token before
--    it links anything. Every phase keeps the same state hash, user and
--    workspace binding, expiry, and service-role-only access.
--
--    install  -> authorize                (kind install, unchanged)
--    authorize                            (kind link, picked from Wallie, unchanged)
--    pick     -> (consumed) choose -> authorize   (kind link, new)
--
-- RLS and grants are unchanged: the table stays service-role only.
--
-- The widened checks are added NOT VALID; the next migration validates them
-- in its own transaction.

set lock_timeout = '5s';

alter table public.github_install_flows
  add column kind text not null default 'install',
  add column installation_choices jsonb;

-- Replaced by the wider checks below, which keep every old guarantee for the
-- install and authorize phases.
-- squawk-ignore ban-drop-constraint
alter table public.github_install_flows drop constraint github_install_flows_phase_check;
-- The same replacement for the phase/installation pairing.
-- squawk-ignore ban-drop-constraint
alter table public.github_install_flows drop constraint github_install_flows_phase_installation_check;

alter table public.github_install_flows
  add constraint github_install_flows_phase_check check (
    phase = any (array['install'::text, 'authorize'::text, 'pick'::text, 'choose'::text])
  ) not valid;

alter table public.github_install_flows
  add constraint github_install_flows_kind_phase_check check (
    (kind = 'install' and phase = any (array['install'::text, 'authorize'::text]))
    or (kind = 'link' and phase = any (array['pick'::text, 'choose'::text, 'authorize'::text]))
  ) not valid;

alter table public.github_install_flows
  add constraint github_install_flows_phase_installation_check check (
    (phase = any (array['install'::text, 'pick'::text])
      and installation_id is null and installation_choices is null)
    or (phase = 'authorize' and installation_id is not null and installation_choices is null)
    or (phase = 'choose' and installation_id is null and installation_choices is not null)
  ) not valid;

alter table public.github_install_flows
  add constraint github_install_flows_installation_choices_check check (
    case
      when installation_choices is null then true
      when jsonb_typeof(installation_choices) <> 'array' then false
      else jsonb_array_length(installation_choices) between 1 and 100
    end
  ) not valid;

comment on column public.github_install_flows.kind is
  'install: GitHub install page flow. link: links an installation already on GitHub.';
comment on column public.github_install_flows.installation_choices is
  'choose phase only: installations of this App the user proved they own or administer, '
  'as [{"id", "login", "type"}], computed server-side from their OAuth token.';
