export const exampleSessionId = "33333333-3333-4333-8333-333333333333";

export const factoryApiBaseCommand = `BASE="\${WALLIE_API_ORIGIN:-https://www.wallie.dev}/api/v1"
BASE="$BASE/workspaces/$WALLIE_WORKSPACE_ID/factories/$WALLIE_FACTORY_ID"`;

export const listSessionsCommand = `${factoryApiBaseCommand}

printf 'Authorization: Bearer %s\\n' "$WALLIE_API_TOKEN" |
  curl -q -fsS --proto '=https' --header @- "$BASE/sessions?limit=1"`;

export const getSessionCommand = `SESSION_ID=${exampleSessionId}

printf 'Authorization: Bearer %s\\n' "$WALLIE_API_TOKEN" |
  curl -q -fsS --proto '=https' --header @- "$BASE/sessions/$SESSION_ID"`;
