/**
 * SQLSTATEs of the workspace bot model and spend RPCs; `invalid` is what refused
 * input means there. A workspace the viewer is not an active member of reads as missing.
 */
export function workspaceBotDatabaseCode<Invalid extends string>(
  code: string | undefined,
  action: "read" | "write",
  invalid: Invalid,
) {
  switch (code) {
    case "42501":
      return action === "read" ? "not_found" : "forbidden";
    case "PT409":
      return "stale";
    case "22023":
      return invalid;
    case "P0010":
      return "workspace_deleting";
    default:
      return "server";
  }
}
