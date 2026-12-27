/**
 * Answers a PostgREST read of `bot_messages` from memory: its filters, HEAD
 * count, order and limit. An unknown filter throws.
 */
export function answerBotMessagesRead(
  stored: readonly { sequence: number }[],
  botId: string,
  request: Request,
): Response {
  const params = new URL(request.url).searchParams;
  const rows = stored.filter((message) => {
    const values: Record<string, unknown> = { ...message, bot_id: botId };
    return [...params].every(([column, filter]) => {
      if (["select", "order", "limit"].includes(column)) return true;
      const [operator, operand] = filter.split(/\.([\s\S]*)/) as [string, string];
      const value = values[column];
      if (operator === "eq") return String(value) === operand;
      // In SQL a null value matches neither.
      if (operator === "neq") return value !== null && String(value) !== operand;
      if (operator === "not" && operand === "is.null") return value !== null;
      if (operator === "in") return operand.slice(1, -1).split(",").includes(String(value));
      if (operator === "lte") return Number(value) <= Number(operand);
      if (operator === "gte") return Number(value) >= Number(operand);
      if (operator === "lt") return Number(value) < Number(operand);
      if (operator === "gt") return Number(value) > Number(operand);
      throw new Error(`Unexpected filter ${column}=${filter}`);
    });
  });
  if (request.method === "HEAD")
    return new Response(null, { headers: { "Content-Range": `*/${String(rows.length)}` } });
  const direction = params.get("order")?.includes("desc") ? -1 : 1;
  rows.sort((left, right) => direction * (left.sequence - right.sequence));
  return Response.json(rows.slice(0, Number(params.get("limit") ?? Infinity)));
}
