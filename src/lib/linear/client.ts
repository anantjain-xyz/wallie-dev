import "server-only";

export const LINEAR_GRAPHQL_ENDPOINT = "https://api.linear.app/graphql";

/** A stalled answer must not hold the form or the worker sweep that waits for it. */
export const LINEAR_REQUEST_TIMEOUT_MS = 10_000;

export function linearRetryAfterSeconds(response: Response) {
  const retryAfter = response.headers.get("retry-after");
  return retryAfter !== null && /^\d{1,8}$/.test(retryAfter)
    ? Math.min(3_600, Math.max(60, Number(retryAfter)))
    : 60;
}

export type LinearIssue = {
  description: string;
  /** Stays the same when the issue moves to another team, which changes its key. */
  id: string;
  identifier: string;
  /** The keys that the issue had before. */
  previousIdentifiers: string[];
  title: string;
  url: string;
};

type LinearIssueResponse = {
  data?: {
    issue?: {
      description: string | null;
      id: string;
      identifier: string;
      previousIdentifiers: string[];
      title: string;
      url: string;
    } | null;
  };
  errors?: Array<{ message: string }>;
};

const issueQuery = /* GraphQL */ `
  query Issue($id: String!) {
    issue(id: $id) {
      id
      identifier
      previousIdentifiers
      title
      description
      url
    }
  }
`;

/** Post one query. `payload` is null when Linear answered with an error status. */
async function postLinearQuery<Payload>(
  apiKey: string,
  body: { query: string; variables?: Record<string, unknown> },
): Promise<{ response: Response; payload: Payload | null }> {
  try {
    const response = await fetch(LINEAR_GRAPHQL_ENDPOINT, {
      body: JSON.stringify(body),
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      method: "POST",
      signal: AbortSignal.timeout(LINEAR_REQUEST_TIMEOUT_MS),
    });
    return { response, payload: response.ok ? ((await response.json()) as Payload) : null };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      throw new Error("Linear did not respond in time. Try again.", { cause: error });
    throw error;
  }
}

export async function fetchLinearIssue(
  apiKey: string,
  issueIdentifier: string,
): Promise<LinearIssue> {
  const { response, payload } = await postLinearQuery<LinearIssueResponse>(apiKey, {
    query: issueQuery,
    variables: { id: issueIdentifier },
  });

  if (!payload) {
    throw new Error(`Linear API request failed: ${response.status} ${response.statusText}`);
  }

  if (payload.errors && payload.errors.length > 0) {
    throw new Error(`Linear API error: ${payload.errors.map((e) => e.message).join("; ")}`);
  }

  const issue = payload.data?.issue;

  if (!issue) {
    throw new Error(`Linear issue not found: ${issueIdentifier}`);
  }

  return {
    description: issue.description ?? "",
    id: issue.id,
    identifier: issue.identifier,
    previousIdentifiers: issue.previousIdentifiers,
    title: issue.title,
    url: issue.url,
  };
}

export async function verifyLinearApiKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const { response, payload } = await postLinearQuery<{
      data?: { viewer?: { id: string } | null };
      errors?: Array<{ message: string }>;
    }>(apiKey, {
      query: /* GraphQL */ `
        query Viewer {
          viewer {
            id
          }
        }
      `,
    });

    if (!payload) {
      return { error: `Linear API returned ${response.status}.`, ok: false };
    }

    if (payload.errors && payload.errors.length > 0) {
      return { error: payload.errors.map((e) => e.message).join("; "), ok: false };
    }

    if (!payload.data?.viewer?.id) {
      return { error: "Linear API key did not return a viewer.", ok: false };
    }

    return { ok: true };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Linear API verification failed.",
      ok: false,
    };
  }
}
