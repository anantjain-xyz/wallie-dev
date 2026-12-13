-- Migration: validate_github_install_flow_picker
--
-- 20261220201700_github_install_flow_picker added the GitHub install flow
-- checks as NOT VALID. Validate them in their own transaction; this takes only
-- a SHARE UPDATE EXCLUSIVE lock, so connect callbacks keep working.

set lock_timeout = '5s';

alter table public.github_install_flows
  validate constraint github_install_flows_phase_check;
alter table public.github_install_flows
  validate constraint github_install_flows_kind_phase_check;
alter table public.github_install_flows
  validate constraint github_install_flows_phase_installation_check;
alter table public.github_install_flows
  validate constraint github_install_flows_installation_choices_check;
