// The create-session dialog keeps its own copy of these two helpers. A module
// shared by the dialog and the bot composer can regroup the chunks the shell's
// lazy dialog loads, which costs bytes on every workspace route
// (scripts/check-route-budgets.ts).

/** A drag carries files (not text or a link). */
export function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  if (Array.from(dataTransfer.types ?? []).includes("Files")) return true;
  return Array.from(dataTransfer.items ?? []).some((item) => item.kind === "file");
}

/** The files of a drop, from `files` or, where a browser leaves that empty, from `items`. */
export function extractDroppedFiles(dataTransfer: DataTransfer | null | undefined): File[] {
  if (!dataTransfer) return [];
  const files = Array.from(dataTransfer.files ?? []);
  if (files.length > 0) return files;
  return Array.from(dataTransfer.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}
