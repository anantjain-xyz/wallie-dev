-- Migration: validate_github_deployment_tracking
--
-- Validates the reporter-shape checks that
-- 20261220200000_github_deployment_tracking added NOT VALID. Every existing
-- source is a reported source with its grant, and every existing observation
-- carries its admission, so both checks hold. VALIDATE takes SHARE UPDATE
-- EXCLUSIVE, which blocks neither reads nor writes.

set lock_timeout = '5s';

alter table internal.factory_deployment_sources
  validate constraint factory_deployment_sources_kind_check;

alter table internal.factory_deployment_observation_revisions
  validate constraint factory_deployment_observation_revisions_reporter_check;
