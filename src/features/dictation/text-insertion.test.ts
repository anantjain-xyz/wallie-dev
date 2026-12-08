import { describe, expect, it } from "vitest";

import { insertDictatedText } from "@/features/dictation/text-insertion";

describe("insertDictatedText", () => {
  it("inserts at the caret and places the caret after the transcript", () => {
    expect(
      insertDictatedText({
        currentValue: "hello world",
        transcript: "there",
        selectionStart: 5,
        selectionEnd: 5,
      }),
    ).toEqual({ nextValue: "hello there world", nextCaret: 11 });
  });

  it("replaces the selected text", () => {
    expect(
      insertDictatedText({
        currentValue: "keep this drop that",
        transcript: "note",
        selectionStart: 10,
        selectionEnd: 14,
      }),
    ).toEqual({ nextValue: "keep this note that", nextCaret: 14 });
  });

  it("appends when the textarea is unfocused", () => {
    expect(
      insertDictatedText({
        currentValue: "Existing draft",
        transcript: "and more",
        selectionStart: null,
        selectionEnd: null,
      }),
    ).toEqual({ nextValue: "Existing draft and more", nextCaret: 23 });
  });

  it("does not double the whitespace around an insertion", () => {
    expect(
      insertDictatedText({
        currentValue: "hello ",
        transcript: " world ",
        selectionStart: 6,
        selectionEnd: 6,
      }),
    ).toEqual({ nextValue: "hello world", nextCaret: 11 });
  });

  it("leaves the draft untouched for an empty transcript", () => {
    expect(
      insertDictatedText({
        currentValue: "unchanged",
        transcript: "   ",
        selectionStart: 3,
        selectionEnd: 4,
      }),
    ).toEqual({ nextValue: "unchanged", nextCaret: 4 });
  });

  it("inserts into an empty field without adding a leading space", () => {
    expect(
      insertDictatedText({
        currentValue: "",
        transcript: "first words",
        selectionStart: 0,
        selectionEnd: 0,
      }),
    ).toEqual({ nextValue: "first words", nextCaret: 11 });
  });
});
