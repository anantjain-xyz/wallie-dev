export type InsertDictatedTextInput = {
  currentValue: string;
  transcript: string;
  selectionStart: number | null;
  selectionEnd: number | null;
};

export type InsertDictatedTextResult = {
  nextCaret: number;
  nextValue: string;
};

/**
 * Insert a transcript at the textarea caret selection (or append when the
 * textarea is unfocused), keeping the existing text intact and separating
 * adjacent words with a single space.
 */
export function insertDictatedText({
  currentValue,
  selectionEnd,
  selectionStart,
  transcript,
}: InsertDictatedTextInput): InsertDictatedTextResult {
  const normalized = transcript.trim();
  const unfocused = selectionStart === null || selectionEnd === null;
  const start = unfocused ? currentValue.length : Math.min(selectionStart, currentValue.length);
  const end = unfocused ? currentValue.length : Math.min(selectionEnd, currentValue.length);

  if (!normalized) {
    return { nextCaret: end, nextValue: currentValue };
  }

  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);
  const needsLeadingSpace = before.length > 0 && !/\s$/.test(before) && !/^\s/.test(normalized);
  const needsTrailingSpace = after.length > 0 && !/^\s/.test(after) && !/\s$/.test(normalized);
  const inserted = `${needsLeadingSpace ? " " : ""}${normalized}${needsTrailingSpace ? " " : ""}`;

  return {
    nextCaret: before.length + inserted.length,
    nextValue: `${before}${inserted}${after}`,
  };
}

/** Inserts at the textarea's live selection, or appends when it isn't focused. */
export function insertDictatedTextAtCaret(
  textarea: HTMLTextAreaElement | null,
  fallbackValue: string,
  transcript: string,
): InsertDictatedTextResult {
  const focused = textarea !== null && document.activeElement === textarea;
  return insertDictatedText({
    currentValue: textarea?.value ?? fallbackValue,
    transcript,
    selectionStart: focused ? textarea.selectionStart : null,
    selectionEnd: focused ? textarea.selectionEnd : null,
  });
}
