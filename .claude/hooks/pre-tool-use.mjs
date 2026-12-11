// PreToolUse: deny edits to generated or immutable files and a short list of
// destructive shell commands. Fails open when git or the input is unavailable.
import { deniedBashReason, protectedEditReason } from "./guards.mjs";
import { baseRef, emit, hooksDisabled, readInput, relativeToRoot, repoRoot, run } from "./lib.mjs";

function deny(reason) {
  emit({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `${reason} (Wallie project hook: .claude/hooks/pre-tool-use.mjs)`,
    },
  });
}

const input = readInput();
if (input && !hooksDisabled()) {
  const cwd = input.cwd || process.cwd();
  const toolInput = input.tool_input ?? {};

  if (input.tool_name === "Bash" && typeof toolInput.command === "string") {
    const reason = deniedBashReason(toolInput.command);
    if (reason) deny(reason);
  } else {
    const filePath = toolInput.file_path ?? toolInput.notebook_path;
    const root = typeof filePath === "string" ? repoRoot(cwd) : null;
    const path = root && relativeToRoot(root, filePath, cwd);
    if (path) {
      const reason = protectedEditReason(
        path,
        (migration) => run("git", ["cat-file", "-e", `${baseRef()}:${migration}`], { cwd: root }).ok,
      );
      if (reason) deny(reason);
    }
  }
}
