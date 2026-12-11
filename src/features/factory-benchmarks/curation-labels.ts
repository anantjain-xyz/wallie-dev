export function benchmarkPurposeLabel(purpose: string) {
  return purpose === "holdout" ? "Holdout" : "Regression";
}

export function benchmarkEligibilityLabel(eligibility: string) {
  switch (eligibility) {
    case "eligible":
      return "Replayable";
    case "ineligible":
      return "Can’t be replayed";
    default:
      return "Not checked";
  }
}

export function readBenchmarkTags(value: FormDataEntryValue | null, previous?: readonly string[]) {
  if (previous && value === previous.join(", ")) return [...previous];
  return typeof value === "string"
    ? value
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean)
    : [];
}
