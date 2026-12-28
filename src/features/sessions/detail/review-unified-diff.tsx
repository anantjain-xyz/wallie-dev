/** How to color each line. "---" and "+++" are file headers only outside a hunk's own lines. */
function patchLineKinds(lines: readonly string[]) {
  let oldLeft = 0;
  let newLeft = 0;
  return lines.map((line) => {
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (!inHunk && line.startsWith("@@")) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      oldLeft = hunk ? Number(hunk[1] ?? 1) : 0;
      newLeft = hunk ? Number(hunk[2] ?? 1) : 0;
      return "hunk";
    }
    if (line.startsWith("+") && (inHunk || !line.startsWith("+++"))) {
      newLeft -= 1;
      return "added";
    }
    if (line.startsWith("-") && (inHunk || !line.startsWith("---"))) {
      oldLeft -= 1;
      return "removed";
    }
    if (!line.startsWith("\\")) {
      oldLeft -= 1;
      newLeft -= 1;
    }
    return "context";
  });
}

export function ReviewUnifiedDiff({ patch, label }: { patch: string; label: string }) {
  const lines = patch.split("\n");
  const kinds = patchLineKinds(lines);
  return (
    <pre
      aria-label={label}
      className="mt-2 max-h-[28rem] overflow-auto rounded-content border border-(--panel-edge) bg-canvas p-3 text-xs leading-5"
      tabIndex={0}
    >
      <code>
        {lines.map((line, index) => {
          const kind = kinds[index];
          return (
            <span
              key={`${index}:${line.slice(0, 20)}`}
              className={
                kind === "added"
                  ? "block bg-success-soft text-success"
                  : kind === "removed"
                    ? "block bg-danger-soft text-danger"
                    : kind === "hunk"
                      ? "block text-accent"
                      : "block text-foreground"
              }
            >
              {line}
              {"\n"}
            </span>
          );
        })}
      </code>
    </pre>
  );
}
