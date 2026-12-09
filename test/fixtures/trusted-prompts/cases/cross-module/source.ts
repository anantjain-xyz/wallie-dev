declare const session: { prompt: string };

const input = { sha: session.prompt };
export const copied = input.sha;
export const STATIC_HEADING = "## Policy";
