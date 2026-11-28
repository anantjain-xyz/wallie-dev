alter table public.session_conversation_messages
  drop column provenance_version restrict;

drop function public.resolve_session_conversation_source(uuid, text, text, text) restrict;
drop function public.append_session_conversation_message_once(uuid, uuid, uuid, uuid, uuid, text, uuid, text, text) restrict;
