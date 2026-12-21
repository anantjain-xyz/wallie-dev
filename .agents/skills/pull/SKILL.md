---
name: pull
description: Merge origin/main into the working branch and resolve conflicts.
---

# Pull

Use this before implementation and whenever the working branch must be reconciled with `origin/main`.

Steps:
- Ensure the working tree is clean or intentionally stashed.
- Run `git fetch origin`.
- Merge `origin/main` with `git -c merge.conflictstyle=zdiff3 merge origin/main`.
- Resolve conflicts by preserving the intent of both sides.
- Run the repo's required validation after the merge.
- Never use `git reset --hard`, `git clean -f`, or force push to escape conflicts.
