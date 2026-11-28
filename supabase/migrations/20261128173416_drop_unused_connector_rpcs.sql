drop function public.enqueue_connector_outbound_delivery(
  uuid, uuid, uuid, uuid, uuid, text, public.connector_outbound_operation, jsonb, uuid, uuid
) restrict;

drop function public.read_connector_outbound_delivery(uuid, uuid, uuid) restrict;

drop function public.resolve_connector_review_actor(
  uuid, uuid, uuid, bigint, bigint, public.connector_provider, text, text, public.connector_actor_kind
) restrict;
