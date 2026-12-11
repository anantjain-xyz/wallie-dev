-- Migration: validate_flow_segment_phase_check
--
-- 20261220190000_flow_live_counts_and_failed_phase added the wider segment
-- phase check as NOT VALID. Validate it in its own transaction; this takes
-- only a SHARE UPDATE EXCLUSIVE lock, so projection reads and writes continue.

set lock_timeout = '5s';

alter table internal.factory_flow_projection_segments
  validate constraint factory_flow_projection_segments_phase_check;
