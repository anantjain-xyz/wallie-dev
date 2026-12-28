/** The actor-scope arguments every service-role factory RPC takes, from a resolved route context. */
export function factoryActorParams(context: {
  workspaceId: string;
  factoryId: string;
  access: { user: { id: string } };
}) {
  return {
    p_workspace_id: context.workspaceId,
    p_factory_id: context.factoryId,
    p_actor_user_id: context.access.user.id,
  };
}
