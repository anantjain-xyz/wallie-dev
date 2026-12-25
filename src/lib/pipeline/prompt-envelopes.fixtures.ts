/** Reads a prompt as an agent would: a BEGIN marker holds until the first END of the same name. */
export function readEnvelopes(prompt: string): { control: string; envelopes: string[] } {
  const envelopes: string[] = [];
  let control = "";
  let rest = prompt;
  for (;;) {
    const begin = /<<<(WALLIE_UNTRUSTED_\w+)_BEGIN>>>/.exec(rest);
    if (!begin) return { control: control + rest, envelopes };
    const end = `<<<${begin[1]}_END>>>`;
    const bodyStart = begin.index + begin[0].length;
    const bodyEnd = rest.indexOf(end, bodyStart);
    if (bodyEnd < 0) throw new Error(`${begin[0]} is never closed.`);
    envelopes.push(rest.slice(bodyStart, bodyEnd));
    control += `${rest.slice(0, begin.index)}[data]`;
    rest = rest.slice(bodyEnd + end.length);
  }
}
